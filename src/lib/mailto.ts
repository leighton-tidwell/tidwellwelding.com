/** A `mailto:` link to one address. The address is percent-encoded, so one that
 * came from the public quote form cannot add its own `?cc=` or `&body=` to the
 * draft that opens. `@` stays readable; the rest is the encoding RFC 6068 defines for mail links. */
export function mailtoHref(address: string, subject?: string): string {
  const to = encodeURIComponent(address.trim()).replace(/%40/g, "@");
  return subject
    ? `mailto:${to}?subject=${encodeURIComponent(subject)}`
    : `mailto:${to}`;
}
