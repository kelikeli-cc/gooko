// Native macOS launcher embedded at Gooko.app/Contents/Helpers/Gooko Server.app/Contents/MacOS/gooko-server.
// Stays alive as the parent process and spawns Node as a child (never exec-over-self) so macOS TCC attributes
// permission prompts (App Management, Files & Folders, etc.) to Gooko's app bundle instead of bare `node`.
#include <ctype.h>
#include <errno.h>
#include <signal.h>
#include <spawn.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

static volatile sig_atomic_t g_child_pid = 0;

static void forward_signal(int sig) {
  int saved_errno = errno;
  pid_t pid = (pid_t)g_child_pid;
  if (pid > 0) {
    kill(pid, sig);
  }
  errno = saved_errno;
}

static char *trim_whitespace(char *s) {
  while (*s && isspace((unsigned char)*s)) s++;
  size_t len = strlen(s);
  while (len > 0 && isspace((unsigned char)s[len - 1])) {
    s[--len] = '\0';
  }
  return s;
}

static bool is_env_name(const char *s) {
  if (!(isalpha((unsigned char)*s) || *s == '_')) return false;
  for (s++; *s; s++) {
    if (!(isalnum((unsigned char)*s) || *s == '_')) return false;
  }
  return true;
}

// KEY=value lines as `set -a; . file` reads plain ones (src/home.ts envFileValue reads them the same way): an optional
// `export`, a quoted value up to its closing quote, an unquoted one up to the first space, so a trailing `# comment`
// is dropped. Nothing is expanded; a line with an unclosed quote or an invalid name is skipped.
static void load_env_file(const char *path) {
  if (!path || !*path) return;
  FILE *fp = fopen(path, "r");
  if (!fp) return;

  char *line = NULL;
  size_t cap = 0;
  ssize_t nread;
  while ((nread = getline(&line, &cap, fp)) != -1) {
    if (nread <= 0) continue;
    char *s = trim_whitespace(line);
    if (*s == '\0' || *s == '#') continue;
    if (strncmp(s, "export", 6) == 0 && isspace((unsigned char)s[6])) {
      s = trim_whitespace(s + 6);
    }
    char *eq = strchr(s, '=');
    if (!eq || eq == s) continue;
    *eq = '\0';
    char *key = trim_whitespace(s);
    char *val = trim_whitespace(eq + 1);
    if (*val == '"' || *val == '\'') {
      char *close = strchr(val + 1, *val);
      if (!close) continue;
      *close = '\0';
      val++;
    } else {
      char *end = val;
      while (*end && !isspace((unsigned char)*end)) end++;
      *end = '\0';
    }
    if (is_env_name(key)) {
      setenv(key, val, 1);
    }
  }
  free(line);
  fclose(fp);
}

static bool is_mount_present(const char *target) {
  size_t tlen = strlen(target);
  while (tlen > 1 && target[tlen - 1] == '/') tlen--;
  struct statfs *mounts = NULL;
  int count = getmntinfo(&mounts, MNT_NOWAIT);
  if (count <= 0 || !mounts) return false;
  for (int i = 0; i < count; i++) {
    size_t mlen = strlen(mounts[i].f_mntonname);
    while (mlen > 1 && mounts[i].f_mntonname[mlen - 1] == '/') mlen--;
    if (mlen == tlen && strncmp(mounts[i].f_mntonname, target, tlen) == 0) {
      return true;
    }
  }
  return false;
}

int main(int argc, char *argv[]) {
  if (argc < 4) {
    fprintf(stderr, "usage: %s <repo-dir> <env-file> <node-bin> [args...]\n", argv[0]);
    return 2;
  }

  const char *repo_dir = argv[1];
  const char *env_file = argv[2];
  const char *node_bin = argv[3];

  load_env_file(env_file);

  const char *require_mount = getenv("GOOKO_REQUIRE_MOUNT");
  if (require_mount && *require_mount && !is_mount_present(require_mount)) {
    fprintf(stderr, "waiting for %s\n", require_mount);
    return 1;
  }

  if (chdir(repo_dir) != 0) {
    fprintf(stderr, "chdir(%s) failed: %s\n", repo_dir, strerror(errno));
    return 1;
  }

  struct sigaction sa;
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = forward_signal;
  sigemptyset(&sa.sa_mask);
  sa.sa_flags = 0;
  sigaction(SIGTERM, &sa, NULL);
  sigaction(SIGINT, &sa, NULL);
  sigaction(SIGHUP, &sa, NULL);

  int child_argc = argc - 3;
  char **child_argv = calloc((size_t)child_argc + 1, sizeof(char *));
  if (!child_argv) {
    fprintf(stderr, "out of memory\n");
    return 1;
  }
  child_argv[0] = (char *)node_bin;
  for (int i = 1; i < child_argc; i++) {
    child_argv[i] = argv[i + 3];
  }
  child_argv[child_argc] = NULL;

  sigset_t block_set, prev_set;
  sigemptyset(&block_set);
  sigaddset(&block_set, SIGTERM);
  sigaddset(&block_set, SIGINT);
  sigaddset(&block_set, SIGHUP);
  sigprocmask(SIG_BLOCK, &block_set, &prev_set);

  posix_spawnattr_t attr;
  posix_spawnattr_init(&attr);
  posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSIGMASK);
  posix_spawnattr_setsigmask(&attr, &prev_set);

  pid_t pid = 0;
  int rc = posix_spawn(&pid, node_bin, NULL, &attr, child_argv, environ);
  posix_spawnattr_destroy(&attr);
  free(child_argv);
  if (rc != 0) {
    sigprocmask(SIG_SETMASK, &prev_set, NULL);
    fprintf(stderr, "posix_spawn(%s) failed: %s\n", node_bin, strerror(rc));
    return 1;
  }

  g_child_pid = pid;
  sigprocmask(SIG_SETMASK, &prev_set, NULL);

  int status = 0;
  for (;;) {
    pid_t w = waitpid(pid, &status, 0);
    if (w < 0) {
      if (errno == EINTR) continue;
      fprintf(stderr, "waitpid failed: %s\n", strerror(errno));
      return 1;
    }
    break;
  }

  g_child_pid = 0;
  if (WIFEXITED(status)) return WEXITSTATUS(status);
  if (WIFSIGNALED(status)) return 128 + WTERMSIG(status);
  return 1;
}
