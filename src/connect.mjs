// Opens the voice for a conversation. If the OpenAI key may not use GPT-Live (yet), the call uses OpenAI's
// earlier voice-to-voice model instead of failing. That is found out before anything is dialled.
import { voiceMaker } from './build.mjs';
import { CallSession } from './engine/session.mjs';
import { withoutLive } from './settings.mjs';

export const LIVE_NOTE = 'Your OpenAI key cannot use GPT-Live, so OpenAI\'s earlier voice model is used. You can also choose Sarvam or ElevenLabs in the settings.';

/** Returns { session, plan, lines, note, earlyError() }. onSession is told about every session that is tried. */
export async function connectCall({ plan, secrets, call, log = () => {}, options, onSession = () => {} }) {
  const open = async (p, note) => {
    const { make, lines } = voiceMaker({ plan: p, secrets, call, log });
    const session = new CallSession({ makeVoice: make, lines, log, options });
    let error = null;
    session.on('error', () => {});
    session.voice.on('error', (e) => { error ||= e; });
    onSession(session);
    try { await session.connect(); } catch (e) { session.voice.close(); throw e; }
    return { session, plan: p, lines, note, earlyError: () => error };
  };
  try { return await open(plan, null); } catch (e) {
    if (plan.engine !== 'live' || ![403, 404].includes(e.status)) throw e;
    log('voice_fallback', { reason: e.message });
    return open(withoutLive(plan), LIVE_NOTE);
  }
}
