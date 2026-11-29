#!/usr/bin/env bash
# Stages what a weekly-cycle job wrote under web/data/game, commits it as github-actions[bot], pushes it to main, and
# starts a deploy of it. A job that wrote nothing commits nothing, and starts a deploy only for a commit on main that
# the newest deploy.yml run does not hold.
#
# Env: MODE (data | lock-commit | lock-upgrade), MESSAGE, GITHUB_TOKEN. GITHUB_OUTPUT, GITHUB_API_URL,
# GITHUB_REPOSITORY, GITHUB_RUN_ID and GITHUB_SERVER_URL come from the runner. The job needs actions: write, which
# includes reading its runs, and contents: write.
#
# The rules (#22):
#   - Only web/data/game is staged. A change anywhere else fails the job, because no game command writes there.
#   - A path matching turns/*/dump-* is never staged, with two exceptions that sit in MODE:
#       lock-commit   a NEW turns/<turn>/dump-<lock>.json or .json.ots, which `lock commit` writes once and never replaces
#       lock-upgrade  a MODIFIED turns/<turn>/dump-<lock>.json.ots, which `lock upgrade` rewrites with its Bitcoin proof
#     Any other change to a dump path, a modified dump included, fails the job and stages nothing.
#   - A *.tmp file is never staged. Every game command writes to a .tmp and renames it, so one that is left holds a write
#     that a crash or a full disk cut short, and a job commits what it has recorded even when a later step failed.
#   - If main moved during the job, one `git pull --rebase` and one more push. A second failure fails the job. Never a
#     force push.
#   - A deploy started means HTTP 204 from the dispatch call. Any other status fails the job with the `gh workflow run`
#     command to run by hand.
set -euo pipefail

mode=${MODE:?MODE is not set}
message=${MESSAGE:?MESSAGE is not set}
data=web/data/game
output=${GITHUB_OUTPUT:-/dev/stdout}

case "$mode" in
data | lock-commit | lock-upgrade) ;;
*)
	echo "::error::MODE must be data, lock-commit or lock-upgrade, not '$mode'"
	exit 1
	;;
esac

export GIT_AUTHOR_NAME='github-actions[bot]' GIT_COMMITTER_NAME='github-actions[bot]'
export GIT_AUTHOR_EMAIL='41898282+github-actions[bot]@users.noreply.github.com'
export GIT_COMMITTER_EMAIL='41898282+github-actions[bot]@users.noreply.github.com'

api_url=${GITHUB_API_URL:-https://api.github.com}
repo=${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is not set}
reply=$(mktemp)
trap 'rm -f "$reply"' EXIT
status=000

# api METHOD PATH [JSON]: one call to the GitHub API. Leaves the HTTP status in $status, "000" when none came, and the
# reply in $reply. The token goes to curl as a config line on its stdin, so it is in no argv that `ps` shows (printf is a
# builtin, so it is not in printf's either), and nothing here prints it.
api() {
	local token=${GITHUB_TOKEN:?GITHUB_TOKEN is not set}
	local args=(--silent --show-error --max-time 60 --config - --request "$1"
		--header "Accept: application/vnd.github+json" --header "X-GitHub-Api-Version: 2022-11-28"
		--output "$reply" --write-out '%{http_code}')
	if (($# > 2)); then
		args+=(--data "$3")
	fi
	status=$(printf 'header = "Authorization: Bearer %s"\n' "$token" | curl "${args[@]}" "$api_url$2") || status=000
}

# dispatch SHA: starts deploy.yml on main. curl treats only a status of 400 or more as a failure, so a 3xx would pass
# without a deploy. Only 204, the status GitHub documents for a dispatch, is a deploy that started.
dispatch() {
	echo "Starting deploy.yml on main."
	api POST "/repos/$repo/actions/workflows/deploy.yml/dispatches" '{"ref":"main"}'
	if [[ $status != 204 ]]; then
		echo "::error::$1 is on main but the deploy was not started (HTTP $status). Run: gh workflow run deploy.yml -R $repo --ref main"
		if [[ -s $reply ]]; then
			head -c 500 "$reply"
			echo
		fi
		exit 1
	fi
	echo "deploy.yml dispatched."
}

# deploy_if_missed: a job that dies after its push and before its dispatch leaves a commit on main that no deploy was
# started for, and the next job finds a clean tree. So a clean tree asks for the newest deploy.yml run on main, and
# starts a deploy when HEAD changes web/ or worker/ since that run's commit. A commit of that run that HEAD's last 100
# commits do not hold cannot be compared, so it starts one too. A lookup that fails warns and leaves the job green.
deploy_if_missed() {
	local head last
	head=$(git rev-parse HEAD)
	api GET "/repos/$repo/actions/workflows/deploy.yml/runs?branch=main&per_page=1"
	if [[ $status != 200 ]] ||
		! last=$(python3 -c 'import json, sys; runs = json.load(open(sys.argv[1]))["workflow_runs"]; print(runs[0]["head_sha"] if runs else "")' "$reply" 2>/dev/null) ||
		[[ -n $last && ! $last =~ ^[0-9a-f]{40}$ ]]; then
		echo "::warning::could not read the newest deploy.yml run on main (HTTP $status), so a commit that was pushed and never deployed would not be found by this run"
		return 0
	fi
	if [[ -z $last ]]; then
		echo "deploy.yml has no run on main to compare HEAD with: no deploy started."
		return 0
	fi
	if [[ $last == "$head" ]]; then
		echo "The newest deploy.yml run on main is at HEAD $head: no deploy started."
		return 0
	fi
	if [[ $(git rev-parse --is-shallow-repository) == true ]]; then
		git fetch --quiet --no-tags --deepen=100 origin "$head" ||
			echo "::warning::could not fetch more history, so the newest deploy.yml run's commit may not be found"
	fi
	if git merge-base --is-ancestor "$last" "$head" 2>/dev/null; then
		if git diff --quiet "$last" "$head" -- web worker; then
			echo "HEAD changes nothing under web/ or worker/ since the newest deploy.yml run's commit $last: no deploy started."
			return 0
		fi
		echo "HEAD changes web/ or worker/ since the newest deploy.yml run's commit $last, and no deploy was started for it."
	else
		echo "::warning::the newest deploy.yml run's commit $last is not among HEAD's last 100 commits, so it cannot be compared with HEAD"
	fi
	dispatch "$head"
}

stray=() refused=() allowed=()
dump_new='^web/data/game/turns/[^/]+/dump-[^/]+\.json(\.ots)?$'
dump_ots='^web/data/game/turns/[^/]+/dump-[^/]+\.json\.ots$'
dump_any='^web/data/game/turns/[^/]+/dump-'

while IFS= read -r -d '' entry; do
	code=${entry:0:2}
	path=${entry:3}
	if [[ $path != "$data"/* ]]; then
		stray+=("$entry")
	elif [[ $path =~ $dump_any ]]; then
		if [[ $mode == lock-commit && $code == '??' && $path =~ $dump_new ]]; then
			allowed+=("$path")
		elif [[ $mode == lock-upgrade && $code == ' M' && $path =~ $dump_ots ]]; then
			allowed+=("$path")
		else
			refused+=("$entry")
		fi
	fi
done < <(git status --porcelain=v1 -z --untracked-files=all)

if ((${#stray[@]})); then
	echo "::error::a command changed files outside $data: ${stray[*]}"
	exit 1
fi
if ((${#refused[@]})); then
	echo "::error::mode $mode may not stage these dump paths, and nothing was staged: ${refused[*]}"
	exit 1
fi

git add -A -- "$data" ":(exclude,glob)$data/turns/*/dump-*" ":(exclude,glob)$data/**/*.tmp"
if ((${#allowed[@]})); then
	git add -- "${allowed[@]}"
fi

# What is staged must be the data, plus exactly the dump paths this mode allows.
staged_dumps=$(git diff --cached --name-only -z -- "$data/turns" | tr '\0' '\n' | grep -E "$dump_any" || true)
expected_dumps=$(printf '%s\n' "${allowed[@]+"${allowed[@]}"}" | sed '/^$/d')
if [[ "$(printf '%s\n' "$staged_dumps" | sort)" != "$(printf '%s\n' "$expected_dumps" | sort)" ]]; then
	echo "::error::the staged dump paths differ from the allowed ones"
	echo "staged:"
	echo "$staged_dumps"
	echo "allowed:"
	echo "$expected_dumps"
	exit 1
fi

if git diff --cached --quiet; then
	echo "Nothing changed under $data: no commit."
	echo "committed=false" >>"$output"
	deploy_if_missed
	exit 0
fi

git diff --cached --stat | tail -5
git commit -q -m "$message" -m "Run: ${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-0}"
sha=$(git rev-parse HEAD)

if ! git push origin HEAD:main; then
	echo "::warning::the push was refused, so main moved or refused it; rebasing once and pushing again"
	if ! git pull --rebase origin main; then
		git rebase --abort || true
		echo "::error::the rebase onto main failed, so $sha is not on main. Nothing was forced. Run this workflow again."
		exit 1
	fi
	if ! git push origin HEAD:main; then
		echo "::error::the second push was refused too, so the data is not on main. Nothing was forced. Run this workflow again."
		exit 1
	fi
	sha=$(git rev-parse HEAD)
fi
echo "Pushed $sha to main."
echo "committed=true" >>"$output"

# A push made with GITHUB_TOKEN starts no workflow, so deploy.yml's push trigger never sees this commit. A
# workflow_dispatch made with GITHUB_TOKEN does start one (needs actions: write).
dispatch "$sha"
