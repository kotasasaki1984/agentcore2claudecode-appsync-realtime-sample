import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

// Public-repository safety check. Reports file:line and rule name only; never prints the matched value.
const checkerPath = "scripts/check-public-safety.mjs";
const testPath = "scripts/check-public-safety.test.mjs";

const email = /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}(?![a-z0-9-])/gi;
const allowedEmailDomain = /(?:^|\.)(?:example\.(?:com|org|net|jp)|example|users\.noreply\.github\.com)$/i;

const token = /\b(?:sk-|gh[pous]_|github_pat_|xox[abprs]-)[a-zA-Z0-9_-]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/g;

// 12-digit AWS account IDs. Documented dummy values are allowed.
const dummyAccounts = new Set(["123456789012", "000000000000", "111111111111"]);
const twelveDigits = /(?<![\w.-])\d{12}(?![\w-]|\.\d)/g;
const accountContext = /(?:arn:aws|amazonaws\.com|account|acct|aws_account|\bsts\b|\biam\b|\becr\b|role)/i;

const iamRoleArn = /arn:aws(?:-cn|-us-gov)?:iam::\d{12}:(?:role|user|root|instance-profile)[\w+=,.@/-]*/gi;
const awsAccountSetting = /(?<![\w.-])["']?(?:aws_account_id|aws-account-id|account[-_]?id|accountId)["']?\s*[:=]\s*["']?(\d{12})(?![\w-]|\.\d)/gi;

// Cloudflare account / zone IDs are 32 hex chars; flag them when tied to an account/zone setting.
const cloudflareAccountSetting = /(?<![\w.-])["']?(?:cloudflare[-_]account[-_]id|account[-_]?id|accountId|zone[-_]?id|zoneId)["']?\s*[:=]\s*["']?([a-f0-9]{32})(?![\w-])/gi;

const oidcWrite = /(?<![\w.-])(?:"id-token"|'id-token'|id-token)\s*:\s*(?:"write"|'write'|write(?![\w.-]))/gi;
const pullRequestTarget = /pull_request_target/gi;
const shellSpace = String.raw`(?:\s|\\\r?\n)+`;
const deployCommand = new RegExp(
  String.raw`(?<![\w.-])(?:` +
    String.raw`wrangler(?:@[\w.-]+)?${shellSpace}(?:(?:pages${shellSpace}|versions${shellSpace})?deploy|versions${shellSpace}upload|publish)` +
    String.raw`|(?:npx${shellSpace})?(?:aws-)?cdk${shellSpace}(?:deploy|destroy)` +
    String.raw`|sam${shellSpace}(?:deploy|sync)` +
    String.raw`|serverless${shellSpace}deploy|sls${shellSpace}deploy` +
    String.raw`|terraform${shellSpace}apply` +
    String.raw`|aws${shellSpace}cloudformation${shellSpace}(?:deploy|create-stack|update-stack)` +
    String.raw`|gh${shellSpace}release${shellSpace}(?:create|edit|upload)` +
    String.raw`|npm${shellSpace}publish` +
    String.raw`)(?![\w.-])`,
  "gi",
);
const deployAction = /(?<![\w.-])(?:cloudflare\/(?:wrangler|pages)-action|aws-actions\/(?:configure-aws-credentials|amazon-ecs-deploy-task-definition)|peaceiris\/actions-gh-pages)(?![\w.-])|(?<![\w.-])uses["']?[ \t]*:[ \t]*["']?(?:[\w.-]+\/)+[\w.-]*\b(?:deploy(?:ment)?|release|publish)\b[\w.-]*(?=@|\s|$)/gi;
const unpinnedAction = /^[ \t]*-?[ \t]*uses[ \t]*:[ \t]*["']?(?!\.\/|docker:\/\/)([^"'#\s]+)["']?/gim;

const workflowPath = /^\.github\/(?:workflows\/[^/]+\.ya?ml|actions\/)/i;

function personalEmail(address) {
  return !allowedEmailDomain.test(address.slice(address.lastIndexOf("@") + 1));
}

export function forbiddenPath(path) {
  const name = basename(path);
  if (path === ".secrets" || path.startsWith(".secrets/") || path.includes("/.secrets/")) return true;
  if (name === ".env") return true;
  if (/^\.env\./.test(name) && !/^\.env\.(?:example|sample|template)$/.test(name)) return true;
  if (/^(?:cdk-outputs\.json|credentials|\.npmrc|\.pypirc)$/.test(name)) return true;
  if (/\.(?:pem|key|p12|pfx)$/i.test(name)) return true;
  return false;
}

function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function readCandidate(root, path) {
  const parts = path.split("/");
  const filename = parts.pop();
  let parent = root;
  for (const part of parts) {
    parent = join(parent, part);
    if (!lstatSync(parent).isDirectory()) throw new Error("Not a directory");
  }
  const target = join(parent, filename);
  const stat = lstatSync(target);
  if (stat.isSymbolicLink()) return readlinkSync(target, "utf8");
  if (!stat.isFile()) throw new Error("Not a regular file");
  return readFileSync(target, "utf8");
}

function lineOf(contents, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (contents.charCodeAt(i) === 10) line += 1;
  return line;
}

export function scanFile(path, contents) {
  const findings = [];
  const add = (index, rule) => findings.push({ path, line: lineOf(contents, index), rule });
  const workflow = workflowPath.test(path);

  if (forbiddenPath(path)) findings.push({ path, line: 1, rule: "forbidden-path" });

  for (const m of contents.matchAll(email)) if (personalEmail(m[0])) add(m.index, "personal-email");
  for (const m of contents.matchAll(token)) add(m.index, "secret-token");
  for (const m of contents.matchAll(iamRoleArn)) {
    const id = m[0].match(/\d{12}/)?.[0];
    if (!id || !dummyAccounts.has(id)) add(m.index, "aws-iam-role-arn");
  }

  for (const m of contents.matchAll(awsAccountSetting)) {
    if (!dummyAccounts.has(m[1])) add(m.index, "aws-account-id");
  }
  for (const m of contents.matchAll(cloudflareAccountSetting)) add(m.index, "cloudflare-account-id");

  // Bare 12-digit numbers: always in workflows; elsewhere only on lines with AWS account context.
  let offset = 0;
  for (const line of contents.split("\n")) {
    if (workflow || accountContext.test(line)) {
      for (const m of line.matchAll(twelveDigits)) {
        if (!dummyAccounts.has(m[0])) findings.push({ path, line: lineOf(contents, offset + m.index), rule: "aws-account-id" });
      }
    }
    offset += line.length + 1;
  }

  if (workflow) {
    for (const m of contents.matchAll(oidcWrite)) add(m.index, "oidc-id-token-write");
    for (const m of contents.matchAll(pullRequestTarget)) add(m.index, "pull-request-target");
    for (const m of contents.matchAll(deployCommand)) add(m.index, "deploy-command");
    for (const m of contents.matchAll(deployAction)) add(m.index, "deploy-action");
    for (const m of contents.matchAll(unpinnedAction)) {
      const ref = m[1];
      const at = ref.lastIndexOf("@");
      if (at === -1 || !/^[0-9a-f]{40}$/.test(ref.slice(at + 1))) add(m.index, "unpinned-action");
    }
  }
  return findings;
}

function main() {
  let root;
  let paths;
  try {
    root = git(["rev-parse", "--show-toplevel"]).replace(/\r?\n$/, "");
    paths = [...new Set(git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], root).split("\0").filter(Boolean))];
  } catch {
    console.error("public-safety: unable to list repository files with Git");
    return 1;
  }

  let failed = false;
  let scanned = 0;
  for (const path of paths) {
    const shown = path.startsWith(".secrets") ? ".secrets/[redacted]" : path;
    if (path === checkerPath || path === testPath) continue;
    const badPath = forbiddenPath(path);
    if (badPath) {
      console.error(`${JSON.stringify(shown)}:1: forbidden-path`);
      failed = true;
    }
    let contents;
    try {
      contents = readCandidate(root, path);
    } catch (error) {
      if (error.code !== "ENOENT") {
        console.error(`${JSON.stringify(shown)}:1: unreadable-file`);
        failed = true;
      }
      continue;
    }
    scanned += 1;
    for (const f of scanFile(path, contents)) {
      if (f.rule === "forbidden-path") continue;
      console.error(`${JSON.stringify(shown)}:${f.line}: ${f.rule} [redacted]`);
      failed = true;
    }
  }
  if (failed) return 1;
  console.log(`public-safety: OK (${scanned} files scanned)`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
