// Projects and what a session needs from one: config, worktrees, copyFiles, scripts, trash, GitHub PRs, and git facts.
export {
  MAX_COPY_FILES,
  MAX_COPY_PATTERNS,
  type Project,
  type ProjectFolderInput,
  sanitizeBranchName,
  slugify,
  validateBranchPrefix,
  validateGitRef,
} from "./projects/common.ts";
export {
  browse,
  commitProjectsHome,
  ensureProjectsGit,
  getProjectDetail,
  loadProjects,
  mergeProjectEnv,
  projectCommitsSettled,
  projectFolder,
  projectInfos,
  removeProjectConfig,
  saveProject,
  summarizeProjectChanges,
} from "./projects/config.ts";
export {
  copyIgnoredFiles,
  folderCopyPatterns,
  normalizeCopyFiles,
  previewCopyFiles,
  worktreeIncludePatterns,
} from "./projects/copy-files.ts";
export {
  gitFacts,
  listBranchCommits,
  sessionDiff,
  syncSessionBase,
} from "./projects/git-inspect.ts";
export {
  fetchPrByUrl,
  fetchPrInfo,
  mergedPrCoversBranch,
  mergeSessionPr,
  normalizePrData,
  parseGitHubSlug,
  selectMatchingPr,
} from "./projects/github.ts";
export {
  appendProjectNote,
  projectNotesMeta,
  projectNotesPath,
} from "./projects/notes.ts";
export {
  PrepareQueue,
  runArchiveScript,
  toolPath,
} from "./projects/scripts.ts";
export {
  folderScriptEnv,
  PORT_SPAN,
  type SessionPlace,
  sessionEnv,
} from "./projects/session-env.ts";
export {
  moveToTrash,
  sweepTrash,
  TRASH_DAYS,
  TRASH_DIR,
} from "./projects/trash.ts";
export {
  allocateSessionWorktrees,
  changedFiles,
  checkoutRepoWorktree,
  createRepoWorktree,
  createWorktree,
  defaultBase,
  deleteLocalBranch,
  hasWarmWorktree,
  inspectWorktree,
  invalidateWarmWorktree,
  isOwnedWorktree,
  listBranches,
  processesIn,
  processesInMany,
  refillWarmWorktree,
  sweepOrphanWarmSlots,
  warmWorktreeStale,
  worktreeBranches,
} from "./projects/worktrees.ts";
