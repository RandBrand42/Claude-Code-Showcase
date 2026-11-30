/**
 * mic.js - microphone environment checks and plain-language error explanations. UMD (window.TunerMic / require).
 * Pure functions, no browser calls, so every branch is tested in node with fake errors.
 */
(function (root, make) {
  var api = make();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.TunerMic = api;
})(typeof self !== 'undefined' ? self : this, function make() {
  'use strict';

  /** env: { isSecureContext, hasMediaDevices, hasGetUserMedia, hasAudioContext, protocol }. */
  function checkEnvironment(env) {
    env = env || {};
    if (!env.hasAudioContext) return { ok: false, code: 'unsupported', message: 'This browser has no Web Audio support, so Tuner cannot analyse a microphone here. Try a current version of Chrome, Edge, Firefox or Safari. The demo source still works.' };
    if (env.isSecureContext === false || (!env.hasMediaDevices && env.protocol === 'http:')) return { ok: false, code: 'insecure', message: 'Browsers only allow microphone access on secure pages (https:// or http://localhost). This page was opened from an insecure address, so the microphone is switched off. Open the app over https or from localhost, or use the demo source or an audio file instead.' };
    if (!env.hasMediaDevices || !env.hasGetUserMedia) return { ok: false, code: 'unsupported', message: 'This browser does not offer microphone capture to web pages. Use the demo source or open an audio file instead.' };
    return { ok: true, code: 'ok', message: '' };
  }

  var TIPS_DENIED = [
    'Click the lock (or tune) icon at the left of the address bar, find Microphone, set it to Allow, then reload the page.',
    'On a phone, also check that the browser itself is allowed to use the microphone in the system settings.',
    'You do not need a microphone to try Tuner: the demo source and audio files work without one.'
  ];

  /** Turn a getUserMedia rejection (a DOMException-like { name, message }) into { code, title, message, tips }. */
  function classifyError(err) {
    var name = err && err.name || '', msg = err && err.message || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      if (/dismiss/i.test(msg)) return { code: 'dismissed', title: 'The permission prompt was dismissed', message: 'No microphone access was granted because the browser prompt was closed without an answer. Nothing was captured.', tips: ['Press "Use microphone" again and choose Allow in the browser prompt.', 'Or use the demo source or an audio file.'] };
      if (/system|operating/i.test(msg)) return { code: 'denied', title: 'The operating system is blocking the microphone', message: 'Your device settings do not allow this browser to use the microphone. Nothing was captured.', tips: ['Open your system privacy settings, allow microphone access for this browser, then try again.', TIPS_DENIED[2]] };
      return { code: 'denied', title: 'Microphone access was blocked', message: 'Access to the microphone was denied, either just now or earlier for this site. Nothing was captured, and Tuner cannot ask again until you change the site setting.', tips: TIPS_DENIED };
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return { code: 'nodevice', title: 'No microphone found', message: 'The browser could not find a microphone on this device. Nothing was captured.', tips: ['Plug in or enable a microphone, then try again.', 'Or use the demo source or an audio file: everything in Tuner works with those.'] };
    if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') return { code: 'busy', title: 'The microphone is not available', message: 'The microphone exists but could not be opened, usually because another app or browser tab is using it.', tips: ['Close other apps or tabs that use the microphone and try again.', 'Or use the demo source or an audio file.'] };
    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') return { code: 'constraint', title: 'The microphone does not support the requested settings', message: 'Tuner asked for a raw, unprocessed signal and this device could not provide it.', tips: ['Try again: Tuner will fall back to the default settings.'] };
    if (name === 'SecurityError') return { code: 'insecure', title: 'The page is not allowed to use the microphone', message: 'The browser refused microphone access for security reasons. This happens on insecure (http) pages and inside frames that do not allow it.', tips: ['Open the app over https or from localhost.', 'Or use the demo source or an audio file.'] };
    if (name === 'TypeError') return { code: 'unsupported', title: 'Microphone capture is not supported here', message: 'This browser or page does not support microphone capture.', tips: ['Use the demo source or an audio file.'] };
    return { code: 'unknown', title: 'The microphone could not be started', message: 'Something unexpected stopped the microphone from starting' + (name ? ' (' + name + ')' : '') + '. Nothing was captured.', tips: ['Try again, or use the demo source or an audio file.'] };
  }

  return { checkEnvironment: checkEnvironment, classifyError: classifyError };
});
