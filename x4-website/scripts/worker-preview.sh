#!/usr/bin/env bash
# Worker Previews in CI (XFO-2850, from the XFO-2844 app-starter): one Worker
# per app, a pull request runs as a Preview of x4-website.
#
#   scripts/worker-preview.sh up     # PR opened or pushed: preview, smoke test, comment
#   scripts/worker-preview.sh down   # PR closed: delete the Preview
#
# Called by .github/workflows/worker-preview.yml from x4-website/, for a PR
# from this repo only (never a fork). Needs in the environment:
#   PR_NUMBER                                    the pull request number (digits)
#   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID  from the GitHub `preview` environment
#   CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET the Access service token (org secrets)
#   GH_TOKEN, GITHUB_REPOSITORY                  to post the URL on the PR
# A Preview has no secret of its own (the `previews` block in wrangler.jsonc has
# no secret and `npm test` fails if one is added). Never prints a secret: the
# token headers go to curl from a file, and only the HTTP status codes and the
# URL are printed. Wrangler is the version in package-lock.json (`npm ci`).
set -euo pipefail
cd "$(dirname "$0")/.."

SMOKE_PATH="${PREVIEW_SMOKE_PATH:-/api/form-config}"
cmd="${1:-}"

case "${PR_NUMBER:-}" in
	'' | *[!0-9]*) echo "::error::PR_NUMBER must be a number." >&2; exit 2 ;;
esac
name="pr-${PR_NUMBER}"

case "$cmd" in
	up)
		out="$(mktemp)"
		headers="$(mktemp)"
		trap 'rm -f "$out" "$headers"' EXIT
		chmod 600 "$headers"
		# `wrangler preview` runs `npm run build` itself (build.command).
		npx wrangler preview --name "$name" --json >"$out"

		# The URL on the preview-only host: https://pr-<n>.x4-website-previews.xfour.co.uk
		parsed="$(node scripts/wrangler-json.mjs preview "$out" "$name")"
		url="$(printf '%s\n' "$parsed" | sed -n 1p)"
		hosts="$(printf '%s\n' "$parsed" | sed -n 2p)"
		if [ -z "$url" ]; then
			echo "Hosts Wrangler returned for ${name}: ${hosts:-none}"
			echo "::error::The Preview ${name} has no URL on the preview-only host. Check that x4-website-previews.xfour.co.uk is attached to x4-website with previews_enabled true (README, Previews)." >&2
			exit 1
		fi
		case "$url" in
			*.workers.dev | *.workers.dev/*)
				echo "::error::The Preview URL is on workers.dev. Previews use the preview-only custom domain (XFO-2844)." >&2
				exit 1 ;;
		esac
		url="${url%/}"

		# Smoke test: with the Access service token the Preview answers 200, with no
		# token Access answers 302 (a redirect to sign-in). Retry: a new Preview can
		# take a short time to answer.
		printf 'CF-Access-Client-Id: %s\nCF-Access-Client-Secret: %s\n' \
			"${CF_ACCESS_CLIENT_ID:?CF_ACCESS_CLIENT_ID is not set}" \
			"${CF_ACCESS_CLIENT_SECRET:?CF_ACCESS_CLIENT_SECRET is not set}" >"$headers"
		with="" without="" home=""
		for attempt in $(seq 1 16); do
			with="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 -H "@${headers}" "${url}${SMOKE_PATH}" || true)"
			home="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 -H "@${headers}" "${url}/" || true)"
			without="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 --max-redirs 0 "${url}${SMOKE_PATH}" || true)"
			echo "Smoke ${attempt}: /api with token ${with}, / with token ${home}, /api without token ${without}"
			if [ "$with" = "200" ] && [ "$home" = "200" ] && [ "$without" = "302" ]; then break; fi
			sleep 15
		done
		if [ "$with" != "200" ] || [ "$home" != "200" ] || [ "$without" != "302" ]; then
			echo "::error::Smoke test failed: expected 200 (Worker) and 200 (page) with the token and 302 without it, got ${with}, ${home} and ${without}." >&2
			exit 1
		fi

		body="Worker Preview: ${url}
Behind Cloudflare Access (XFour staff sign-in). It has no Dynamics access, so a form answers \"call us instead\" and no Lead is made. Deleted when this PR closes."
		gh pr comment "$PR_NUMBER" --repo "$GITHUB_REPOSITORY" --edit-last --create-if-none --body "$body" >/dev/null
		echo "Preview ready: ${url}"
		;;

	down)
		log="$(mktemp)"
		trap 'rm -f "$log"' EXIT
		if npx wrangler preview delete --name "$name" >"$log" 2>&1; then
			echo "Preview ${name} deleted."
		elif grep -qiE 'not found|does not exist|no preview' "$log"; then
			echo "Preview ${name} did not exist. Nothing to delete."
		else
			tail -n 20 "$log" >&2
			echo "::error::Could not delete the Preview ${name}." >&2
			exit 1
		fi
		;;

	*)
		echo "Usage: worker-preview.sh up | down" >&2
		exit 2
		;;
esac
