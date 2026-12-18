/** Pasted text that does not parse as JSON, the only form the import takes (checked before asking the server). */
export function hasMalformedMcpImportJson(text: string): boolean {
  try {
    JSON.parse(text.trim());
    return false;
  } catch {
    return true;
  }
}
