export const SCHOOL_PREFIX = "[안민초]";
export const SCHOOL_MEMBERS = ["me", "wife", "son"] as const;

export function isSchoolTitle(title: string): boolean {
  return title.trimStart().startsWith(SCHOOL_PREFIX);
}

export function calendarImportMembers(title: string): Array<"me" | "wife" | "son"> {
  return isSchoolTitle(title) ? [...SCHOOL_MEMBERS] : ["me"];
}

// Keep the event ID stable, but refresh already imported school recipients once.
// Android uses the identical suffix so switching clients does not rewrite events.
export function calendarImportFingerprintFields(fields: string, title: string): string {
  return isSchoolTitle(title) ? fields + "\u001fmemberIds=me,wife,son" : fields;
}

export function membersAfterTitleChange(
  previousTitle: string, title: string, selected: Array<"me" | "wife" | "son">,
): Array<"me" | "wife" | "son"> {
  return !isSchoolTitle(previousTitle) && isSchoolTitle(title) ? [...SCHOOL_MEMBERS] : selected;
}
