// One phone number, typed by a person. Anything that looks like a list or a trick is refused.
const EMERGENCY = new Set(['100', '101', '102', '103', '104', '108', '112', '139', '181', '1033', '1066', '1070', '1073', '1091', '1098', '1930', '911', '999']);

export function parseNumber(input, { allowedCountries = ['91'] } = {}) {
  const raw = String(input ?? '').trim();
  const bad = (reason) => ({ ok: false, reason });
  if (!raw) return bad('No phone number was given.');
  if (raw.length > 24) return bad('Give one phone number. This agent does not call lists.');
  if (/[<>;&|/\n]|,|\b(and|or|aur)\b/i.test(raw)) return bad('Give one phone number. This agent does not call lists.');
  if (/[a-z]/i.test(raw)) return bad('That is not a phone number.');
  const digits = raw.replace(/[\s().-]/g, '');
  if (!/^\+?\d+$/.test(digits)) return bad('That is not a phone number.');
  const bare = digits.replace(/^\+/, '');
  if (EMERGENCY.has(bare)) return bad('Emergency and helpline numbers cannot be called.');
  let e164;
  if (digits.startsWith('+')) e164 = bare;
  else if (/^00\d{8,}/.test(bare)) e164 = bare.slice(2);
  else if (/^0?[1-9]\d{9}$/.test(bare)) e164 = `91${bare.replace(/^0/, '')}`;
  else if (/^91[1-9]\d{9}$/.test(bare)) e164 = bare;
  else return bad('That number has the wrong length. For India give 10 digits, for other countries start with +.');
  if (!/^[1-9]\d{7,14}$/.test(e164)) return bad('That number has the wrong length.');
  const country = allowedCountries.map(String).find((c) => e164.startsWith(c));
  if (!country) return bad(`Only numbers in these countries can be called: ${allowedCountries.map((c) => `+${c}`).join(', ')}.`);
  if (country === '91') {
    const national = e164.slice(2);
    if (national.length !== 10) return bad('An Indian number has 10 digits after +91.');
    if (/^(1900|1901|190)/.test(national)) return bad('Premium-rate numbers cannot be called.');
    if (/^(\d)\1{9}$/.test(national)) return bad('That is not a real phone number.');
  }
  return { ok: true, e164: `+${e164}`, country, mobile: country === '91' ? /^[6-9]/.test(e164.slice(2)) : null };
}

/** Do the digits of this number appear in something the user typed? */
export function typedByUser(e164, texts) {
  const want = String(e164).replace(/\D/g, '').slice(-10);
  if (want.length < 8) return false;
  return texts.some((t) => String(t || '').replace(/[\s().+-]/g, '').includes(want));
}
