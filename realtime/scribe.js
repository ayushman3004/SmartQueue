import { acquireStream, currentConsultation, endConsultation, releaseStream } from '../src/modules/doctor/consultation.js';
import { speechSocket } from '../src/modules/doctor/scribe-service.js';
import { maskIdentifiers } from '../src/shared/scribePrivacy.js';

// The client opens a dedicated, non-reconnecting socket for each stretch of
// speech. No room broadcasts, replay buffers or patient/session IDs upstream.
export function attachScribe(socket, refreshSession, connect = speechSocket) {
  if (!['doctor', 'admin'].includes(socket.user?.role)) return;
  socket.once('scribe:open', async sessionId => {
    let upstream, session, patient, timer, validation, deadline;
    let closed = false, ready = false, finishing = false, validating = false;
    let started, bytes = 0, outstanding = 0, checkedAt = Date.now();
    // An interrupted stream has no resumable client. Only a clean finish
    // releases the stream for pause or review while keeping consent active.
    const abandon = () => endConsultation({ sessionId, reason: 'failed' }).catch(() => {});
    function close(failed = true) {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      clearInterval(validation);
      upstream?.terminate();
      if (session) void abandon();
      if (failed && socket.connected) socket.emit('scribe:failed');
    }
    socket.once('disconnect', () => close(false));
    function watch() {
      clearTimeout(timer);
      timer = setTimeout(close, 12000);
    }
    async function authorize() {
      const user = await refreshSession(socket);
      if (!['doctor', 'admin'].includes(user.role) || user.doctorAccess?.mustChangePassword) throw new Error();
      return user;
    }
    async function validate() {
      if (validating || closed) return;
      validating = true;
      try {
        const visit = await currentConsultation(await authorize(), sessionId);
        if (visit.session.stage !== 'capture' || visit.session.stream !== session?.stream) return close();
        checkedAt = Date.now();
      } catch { close(); }
      finally { validating = false; }
    }
    try {
      watch();
      const claim = await acquireStream(await authorize(), sessionId);
      if (closed) return abandon();
      ({ session, patient } = claim);
      upstream = connect(session.locale);
      upstream.on('error', close);
      upstream.on('close', () => close());
      validation = setInterval(validate, 5000);
      const until = Math.min(session.captureUntil.getTime(), session.expiresAt.getTime());
      // Allow the worklet to drain its final frame at the capture deadline.
      deadline = setTimeout(close, until - Date.now() + 10000);
      upstream.on('message', async data => {
        if (closed) return;
        try {
          const result = JSON.parse(data);
          if (!ready) {
            if (result.ready !== true) return close();
            ready = true;
            started = Date.now();
            watch();
            if (started >= until) return close();
            socket.emit('scribe:ready', { remainingMs: until - started });
            return;
          }
          const done = result.done === true;
          if (done && !finishing) return close();
          if (!done && --outstanding < 0) return close();
          const partial = typeof result.partial === 'string';
          const text = partial ? result.partial : result.text;
          if (typeof text !== 'string' || text.length > 10000 || (!partial &&
              (!Number.isFinite(result.start) || result.start < 0 || result.start > 301))) return close();
          const masked = maskIdentifiers(text, patient);
          if (done) {
            if (partial || outstanding !== 0) return close();
            // Preserve ordering: allow review/resume only after the DB lease is gone.
            const finished = session;
            session = null;
            close(false);
            const released = await releaseStream(finished, { complete: bytes > 0 }).catch(() => false);
            if (!released) return socket.emit('scribe:failed');
          } else watch();
          socket.emit('scribe:result', partial ? { partial: masked } : { text: masked, start: result.start, done });
        } catch { close(); }
      });
      socket.on('scribe:frame', pcm => {
        if (closed) return;
        if (!ready || finishing || !Buffer.isBuffer(pcm) || !pcm.length || pcm.length % 2 || pcm.length > 6400 ||
            ++outstanding > 25 || Date.now() > until + 1500 || Date.now() - checkedAt > 12000) return close();
        bytes += pcm.length;
        if (bytes > 32000 * 301 || bytes > 32 * (Date.now() - started + 2000)) return close();
        upstream.send(pcm);
      });
      socket.once('scribe:finish', () => {
        if (closed) return;
        if (!ready) return close();
        finishing = true;
        upstream.send('finish');
        watch();
      });
    } catch { close(); }
  });
}
