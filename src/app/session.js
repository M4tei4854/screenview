'use strict';

/**
 * The conversation between the panel and Claude: what is waiting to be
 * answered, and when Claude may be interrupted with a screen change.
 * No Electron in here, so all of it can be tested with a fake clock.
 */

const TIMING = {
  afterComment: 90000,   // quiet time after Claude made a suggestion
  afterSilence: 45000,   // quiet time after Claude looked and said nothing
  afterAnswer: 30000,    // quiet time after answering the user
  userAwaySecs: 120,     // no mouse or keyboard for this long: do not look
};

class Session {
  /**
   * @param {object} deps
   * @param {() => number} deps.now
   * @param {() => Promise<object|null>} deps.takeShot  full picture, or null when not allowed
   * @param {(shot:object, box:object|null) => object[]} deps.encode  pictures ready to send
   * @param {(shot:object, area:object) => object} deps.crop
   * @param {{markSeen:Function, reset:Function}} deps.detector
   * @param {object} deps.ui  message(type, text), thinking(bool), link(bool)
   * @param {(line:string) => void} [deps.log]
   * @param {(what:string, text?:string) => void} [deps.trace]  for tests: every step, with text
   * @param {object} [deps.timing]  replaces parts of TIMING
   */
  constructor(deps) {
    Object.assign(this, deps);
    this.log = deps.log || (() => {});
    this.trace = deps.trace || (() => {});
    this.timing = Object.assign({}, TIMING, deps.timing);
    this.connected = false;
    this.paused = false;
    this.locked = false;
    this.suggestions = true;
    this.ended = false;
    this.inbox = [];
    this.unanswered = [];
    this.pending = null;
    this.lastShot = null;
    this.lastEvent = null;
    this.change = null;
    this.quietUntil = 0;
    this.delivering = false;
  }

  get canLook() { return this.connected && !this.paused && !this.locked && !this.ended; }

  connect() {
    this.connected = true;
    this.inbox = this.unanswered.concat(this.inbox);
    this.unanswered = [];
    this.quietUntil = this.now() + this.timing.afterAnswer;
    this.detector.reset();
    this.change = null;
    this.ui.link(true);
    this._showThinking();
  }

  disconnect() {
    this.connected = false;
    this.pending = null;
    this.lastEvent = null;
    this.forgetPictures();
    this.ui.link(false);
    this._showThinking();
  }

  forgetPictures() {
    this.lastShot = null;
    this.change = null;
    for (const m of this.inbox.concat(this.unanswered)) m.shot = null;
    this.detector.reset();
  }

  setPaused(on) {
    this.paused = on;
    if (on) this.forgetPictures();
  }

  setLocked(on) {
    this.locked = on;
    if (on) this.forgetPictures();
  }

  setSuggestions(on) { this.suggestions = on; }

  end() {
    this.ended = true;
    this.forgetPictures();
    return this._pump();
  }

  async userMessage(text) {
    const message = { text, at: this.now(), shot: null };
    this.inbox.push(message);
    this._showThinking();
    if (this.canLook) message.shot = await this.takeShot();
    if (!this.canLook) message.shot = null;
    message.ready = true;
    return this._pump();
  }

  /** Called every tick with the detector's verdict, or undefined if it did not look this time. */
  onTick(change, userIdleSecs) {
    if (change !== undefined) this.change = change;
    this.userIdleSecs = userIdleSecs;
    return this._pump();
  }

  /** Claude's only move: say something (or nothing), then wait for the next event. */
  next({ say, waitMs }) {
    const text = typeof say === 'string' ? say.trim() : '';
    this.trace('next', text);
    if (text) this._speak(text);
    else if (this.unanswered.length) {
      return Promise.resolve({
        reason: 'answer_first',
        messages: this.unanswered.map((m) => m.text),
        images: [],
      });
    } else if (this.lastEvent === 'change') {
      this.quietUntil = this.now() + this.timing.afterSilence;
    }
    this.lastEvent = null;

    return new Promise((resolve) => {
      this.pending = { resolve, deadline: this.now() + waitMs };
      this._pump();
    });
  }

  zoom(area) {
    this.trace('zoom', JSON.stringify(area));
    if (!this.lastShot || !this.canLook) return null;
    return this.crop(this.lastShot, area);
  }

  _speak(text) {
    const answering = this.unanswered.length > 0;
    if (answering) this.log('answered in ' + ((this.now() - this.unanswered[0].at) / 1000).toFixed(1) + ' s');
    this.unanswered = [];
    this.ui.message(this.lastEvent === 'change' ? 'suggestion' : 'chat', text);
    this.quietUntil = this.now() + (this.lastEvent === 'change' ? this.timing.afterComment : this.timing.afterAnswer);
    this._showThinking();
  }

  _showThinking() {
    this.ui.thinking(this.connected && this.inbox.length + this.unanswered.length > 0);
  }

  _changeIsDue() {
    return this.canLook && this.suggestions && this.change && this.change.changed && this.change.settled &&
      this.now() >= this.quietUntil && this.userIdleSecs < this.timing.userAwaySecs;
  }

  async _pump() {
    if (!this.pending || this.delivering) return;
    this.delivering = true;
    try {
      if (this.ended) return this._deliver({ reason: 'ended', images: [] });

      if (this.inbox.length && this.inbox.every((m) => m.ready)) {
        // Written while nobody was connected: there is no picture from that moment.
        const late = !this.inbox[this.inbox.length - 1].shot && this.canLook ? await this.takeShot() : null;
        if (!this.pending) return undefined;
        const batch = this.inbox;
        const shot = this.canLook ? batch[batch.length - 1].shot || late : null;
        this.inbox = [];
        this.unanswered = batch.map((m) => ({ text: m.text, at: m.at, shot: null, ready: true }));
        this.lastShot = shot;
        if (shot) {
          this.change = null;
          this.detector.markSeen();
        }
        return this._deliver({
          reason: 'message',
          messages: batch.map((m) => m.text),
          paused: this.paused,
          images: shot ? this.encode(shot, null) : [],
        });
      }

      if (this._changeIsDue()) {
        const box = this.change.box;
        const shot = await this.takeShot();
        if (this.inbox.length || !this.canLook || !this.pending) return undefined;
        if (!shot) return undefined;
        this.lastShot = shot;
        this.change = null;
        this.detector.markSeen();
        return this._deliver({ reason: 'change', images: this.encode(shot, box) });
      }

      if (this.now() >= this.pending.deadline) return this._deliver({ reason: 'quiet', images: [] });
      return undefined;
    } finally {
      this.delivering = false;
      if (this.pending && (this.ended || (this.inbox.length && this.inbox.every((m) => m.ready)))) this._pump();
    }
  }

  _deliver(event) {
    const { resolve } = this.pending;
    this.pending = null;
    this.lastEvent = event.reason;
    this.log('shown to Claude: ' + event.reason);
    this.trace(event.reason, (event.messages || []).join(' | '));
    resolve(event);
  }
}

module.exports = { Session, TIMING };
