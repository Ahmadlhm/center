export function studentValidationError(name: string, contact: string): string | null {
  name = name.trim();
  if (name.length > 150 || (name.match(/\p{L}/gu)?.length ?? 0) < 2 || !/^[\p{L}\p{M}\p{Zs}'’\-]+$/u.test(name)) {
    return "أدخل اسم طالب من حرفين على الأقل، دون أرقام.";
  }
  contact = contact.trim();
  if (!contact) return null;
  const phone = contact.replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15)).replace(/[\p{Zs}().\-]/gu, "");
  return contact.length <= 40 && /^(?:[0-9]{8,15}|\+[1-9][0-9]{7,14})$/.test(phone)
    ? null
    : "أدخل رقم هاتف ولي الأمر من ٨ إلى ١٥ رقمًا، مع رمز الدولة إن لزم.";
}
