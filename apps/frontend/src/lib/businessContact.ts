export interface BusinessContactInfo {
  phone?: string | null;
  secondaryPhone?: string | null;
  ownerPhone?: string | null;
  ownerSecondaryPhone?: string | null;
}

/** Remove blanks and duplicates (ignoring phone formatting) from a list of numbers. */
export function uniquePhones(...values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const phones: string[] = [];

  for (const value of values) {
    const phone = value?.trim();
    if (!phone) continue;
    const key = phone.replace(/\D/g, '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    phones.push(phone);
  }

  return phones;
}

/**
 * Owner Profile numbers take precedence over business settings. When the BO
 * has added one or two mobile numbers, only those are shown; business settings
 * numbers are used only as a fallback.
 */
export function getBusinessPhones(contact?: BusinessContactInfo | null): string[] {
  if (!contact) return [];

  const ownerPhones = uniquePhones(contact.ownerPhone, contact.ownerSecondaryPhone);
  if (ownerPhones.length > 0) return ownerPhones.slice(0, 2);

  return uniquePhones(contact.phone, contact.secondaryPhone).slice(0, 2);
}
