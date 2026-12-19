// The wide reading of a shell command as a query of git state (`lib/inner-seal/git-state-warning.js`), over the command string alone. Each list is one ruling of the plan (S2): what the warning counts as a check of the state, and what it does not.
import test from 'node:test';
import assert from 'node:assert/strict';

import { isWideGitRead } from '../lib/inner-seal/git-state-warning.js';

// The commands of a list the reading answers wrongly for: the ones it misses of a list of hits, the ones it hits of a list of misses.
const missed = commands => commands.filter(command => !isWideGitRead(command));
const hit = commands => commands.filter(isWideGitRead);

test('a command of git metadata reads is a hit, with the static helpers around it: the arena\'s hits, a `cd` or `-C` literal read by its shape alone, a safe environment and filters of the output (S2)', () => {
  assert.deepEqual(missed([
    'git status -sb && git log -1 --oneline',
    'git status --branch',
    'git status --short && git diff --stat',
    'git branch --show-current; git rev-parse --short HEAD',
    'git show --stat HEAD',
    'git -C /other status -s',
    '# lead\npwd; cd /ws &&\n# note | &&\ngit -C . -c core.fsmonitor=false status --short 2>&1 | head -n 1 # | suspicious\n',
    'echo \'a; #|b\'; git status -s | tail -1 | cat',
    'cd x && git -C y log -5 --oneline',
    'cd ../x && git status -s\ngit log -3 --oneline',
    'GIT_OPTIONAL_LOCKS=0 git status -s',
    'env LC_ALL=C GIT_PAGER=cat git log -3 --oneline',
    'command git status -s',
    'git --no-pager log --oneline -n 5 2>/dev/null | head -n 20',
    'git remote -v', 'git branch -a', 'git branch --list \'feat*\'', 'git tag --list', 'git worktree list --porcelain', 'git rev-parse --abbrev-ref HEAD',
    'git diff --name-only && git show -s HEAD', 'git ls-files', 'git describe --tags', 'git merge-base main HEAD', 'git reflog show', 'git for-each-ref refs/heads',
    'git config --get user.name', 'git config --list',
  ]), []);
});

test('what is no git metadata read is no hit: a patch or a blob, an external program, a verbose status, a redirect that writes, a pipe into anything but a filter, a command of another program and a dynamic path (S2)', () => {
  assert.deepEqual(hit([
    'git status -v',
    'git log -p', 'git log --patch', 'git log -5 --oneline -p', 'git diff', 'git diff --stat -p', 'git show HEAD', 'git show HEAD:src/a', 'git show --stat HEAD:src/a', 'git diff --no-index --stat a b',
    'git log --ext-diff', 'git diff --stat --output=out',
    'git status > target', 'git status | head file', 'git status |& head', 'git status | grep M', 'git status 2> err', 'git status; git diff',
    'git log -5 --oneline\nnpm test', 'git status && npm test', 'echo hi | git status', 'git status && cd x', 'cd x* && git status', 'cd ~ && git status', 'cd - && git status', 'cd a b && git status',
    'git -C "$DIR" status', 'git -C $(pwd) status', 'git -C x* status', 'git -C status', 'git -x status', 'git -c core.pager=less status', 'git status &', 'git status &&',
    'FOO=1 git status', 'sudo git status', 'git', 'git 9status', 'git status || true', 'git status -s || echo none', '',
  ]), []);
});

test('a write of the repository is no hit and no state write: the commit, the ref, the index, the config and the stash that change it, however a read flag stands beside them (S2)', () => {
  assert.deepEqual(hit([
    'git commit -m x', 'git commit --amend', 'git push', 'git pull', 'git fetch', 'git add .', 'git rm a', 'git mv a b', 'git checkout main', 'git switch main', 'git reset --hard', 'git restore a',
    'git merge main', 'git rebase main', 'git stash', 'git cherry-pick abc', 'git revert abc', 'git clean -fd', 'git init',
    'git branch newbranch', 'git branch -d old', 'git branch -m old new', 'git branch --show-current newname', 'git tag v1', 'git tag -d v1', 'git tag -a v1 -m x', 'git tag -l -d v1',
    'git remote add o u', 'git remote remove o', 'git worktree add ../w', 'git worktree list && git worktree remove ../w',
    'git config user.name x', 'git config --unset user.name', 'git config --get user.name --add k v', 'git config --list --edit', 'git config -e',
    'git config set user.name x', 'git config unset user.name', 'git config edit', 'git config set -- user.name --list', 'git config set --global user.name --list',
    'git status -sb && git commit -m x', 'git commit -m x && git status -sb',
  ]), []);
});
