/** A `mailto:` link to one address. The address is percent-encoded, so one that
 * came from the public quote form cannot add its own `?cc=` or `&body=` to the
 * draft that opens. `@` stays readable; the characters that could end the
 * address or start a field, such as `?`, `&`, `#`, `=` and `,`, are encoded. */
export function mailtoHref(address: string, subject?: string): string {
  const to = encodeURIComponent(address.trim()).replace(/%40/g, "@");
  return subject
    ? `mailto:${to}?subject=${encodeURIComponent(subject)}`
    : `mailto:${to}`;
}
