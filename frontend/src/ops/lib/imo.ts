/** IMO ship number: seven digits, the last being the check digit of the weighted sum of the first six. */
export function validImo(text: string): boolean {
  const s = text.trim().replace(/^IMO\s*/i, '');
  if (!/^\d{7}$/.test(s)) return false;
  const sum = [...s.slice(0, 6)].reduce((t, d, i) => t + Number(d) * (7 - i), 0);
  return sum % 10 === Number(s[6]);
}
