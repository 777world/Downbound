"use strict";
// One outstanding progress update and one latest replacement per active job.
// Non-progress events are never coalesced. Flush progress before a control or
// terminal event for that job, preserving the channel's FIFO ordering.
function createProgressSender(send, onError) {
  const pending = new Map();
  const inflight = new Map();
  let closed = false;
  function report(error) {
    if (closed) return;
    closed = true;
    pending.clear();
    inflight.clear();
    onError(error);
  }
  function transmit(message, callback = () => {}) {
    if (closed) return;
    try { send(message, error => { if (error) report(error); else if (!closed) callback(); }); }
    catch (error) { report(error); }
  }
  function progress(message) {
    const id = message.id;
    if (closed) return;
    if (inflight.has(id)) { pending.set(id, message); return; }
    const ticket = {};
    inflight.set(id, ticket);
    transmit(message, () => {
      if (inflight.get(id) !== ticket) return;
      inflight.delete(id);
      const next = pending.get(id);
      pending.delete(id);
      if (next) progress(next);
    });
  }
  return {
    send(message) {
      if (closed) return;
      if (message.type === "event" && message.name === "progress") { progress(message); return; }
      const latest = pending.get(message.id);
      if (latest) {
        pending.delete(message.id);
        transmit(latest);
      }
      if (message.type === "settled") inflight.delete(message.id);
      transmit(message);
    },
    close() { closed = true; pending.clear(); inflight.clear(); },
  };
}
module.exports = {createProgressSender};

