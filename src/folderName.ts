// Whether a workspace name can be its local folder (paodo/<name>/) as is: PAODO Workspaces applies the same rule
// to new names, so an older name that breaks it is refused here rather than renamed into a collision.

/** Characters a name cannot hold on every system, `/` aside (it separates a path's names). */
export const UNSAFE_CHAR = /[\\<>:"|?*\u0000-\u001F\u007F]/;
export const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Why a workspace name cannot be its local folder's name, or null when it can be used as is. */
export function folderNameProblem(name: string): string | null {
  if (!name.trim()) return "it is empty";
  if (name.includes("/") || UNSAFE_CHAR.test(name)) return 'it contains one of / \\ < > : " | ? * or a control character';
  if (name.startsWith(".") || name.endsWith(".")) return "it starts or ends with a dot";
  if (WINDOWS_DEVICE.test(name)) return "it is a reserved name on Windows";
  return null;
}
