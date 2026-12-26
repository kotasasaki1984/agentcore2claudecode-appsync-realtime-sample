import test from "node:test";
import assert from "node:assert/strict";
import { scanFile, forbiddenPath } from "./check-public-safety.mjs";

const rules = (path, contents) => scanFile(path, contents).map((f) => f.rule);
const WF = ".github/workflows/example.yml";

// Values are assembled at runtime so this test file holds no literal secrets or IDs.
const acct = ["9876", "5432", "1098"].join("");
const cfId = "ab".repeat(16);
const mail = ["someone", "corp-domain.co.jp"].join("@");

test("current-style sample content is not flagged", () => {
  assert.deepEqual(rules("lib/stack.ts", "`arn:aws:bedrock:*:${this.account}:inference-profile/*`"), []);
  assert.deepEqual(rules("frontend/.env.example", "VITE_USER_POOL_ID=ap-northeast-1_xxxxxxx\nVITE_TRIGGER_URL=https://xxxxxxxxxx.lambda-url.ap-northeast-1.on.aws/"), []);
  assert.deepEqual(rules("README.md", "account 123456789012 is a dummy\nmail: user@example.com"), []);
  assert.deepEqual(rules("scripts/deploy-agent.sh", "npx cdk deploy --outputs-file cdk-outputs.json"), []);
  assert.deepEqual(rules("package.json", '"deploy": "cdk deploy --require-approval never"'), []);
  assert.equal(forbiddenPath("frontend/.env.example"), false);
});

test("workflows reject OIDC write, pull_request_target and deploy steps", () => {
  assert.ok(rules(WF, "permissions:\n  id-token: write\n").includes("oidc-id-token-write"));
  assert.ok(rules(WF, 'permissions:\n  "id-token": "write"\n').includes("oidc-id-token-write"));
  assert.ok(rules(WF, "on:\n  pull_request_target:\n").includes("pull-request-target"));
  assert.ok(rules(WF, "      - uses: aws-actions/configure-aws-credentials@" + "a".repeat(40)).includes("deploy-action"));
  assert.ok(rules(WF, "      - run: npx wrangler deploy").includes("deploy-command"));
  assert.ok(rules(WF, "      - run: npx cdk deploy --require-approval never").includes("deploy-command"));
  assert.ok(rules(WF, "      - run: cdk " + "\\" + "\n          deploy").includes("deploy-command"));
});

test("workflows require full SHA pins", () => {
  assert.ok(rules(WF, "      - uses: actions/checkout@v4").includes("unpinned-action"));
  assert.deepEqual(rules(WF, "      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0"), []);
  assert.deepEqual(rules(WF, "permissions:\n  contents: read\n  id-token: none"), []);
});

test("real AWS account IDs and IAM role ARNs are flagged, dummies are not", () => {
  assert.ok(rules("lib/a.ts", `const role = "arn:aws:iam::${acct}:role/deploy"`).includes("aws-iam-role-arn"));
  assert.ok(rules("README.md", `aws account id: ${acct}`).includes("aws-account-id"));
  assert.ok(rules("x.txt", `image ${acct}.dkr.ecr.ap-northeast-1.amazonaws.com/app`).includes("aws-account-id"));
  assert.ok(rules(WF, `env:\n  X: "${acct}"`).includes("aws-account-id"));
  assert.deepEqual(rules("README.md", "arn:aws:iam::123456789012:role/example").filter((r) => r === "aws-account-id"), []);
});

test("Cloudflare 32-hex IDs in account settings are flagged", () => {
  assert.ok(rules("wrangler.toml", `account_id = "${cfId}"`).includes("cloudflare-account-id"));
  assert.deepEqual(rules("wrangler.toml", 'account_id = "<your-account-id>"'), []);
});

test("secret files are forbidden, samples are allowed", () => {
  for (const p of [".env", "frontend/.env", "frontend/.env.production", ".secrets/keys.txt", "cdk-outputs.json", "certs/server.pem"]) {
    assert.equal(forbiddenPath(p), true, p);
  }
  for (const p of ["frontend/.env.example", ".env.sample", "README.md"]) assert.equal(forbiddenPath(p), false, p);
});

test("real email addresses are flagged, example and noreply are not", () => {
  assert.ok(rules("README.md", `contact: ${mail}`).includes("personal-email"));
  assert.deepEqual(rules("README.md", "a@example.com b@example.jp 1+user@users.noreply.github.com"), []);
});

test("token-like strings are flagged", () => {
  assert.ok(rules("a.txt", "AKIA" + "A".repeat(16)).includes("secret-token"));
  assert.ok(rules("a.txt", "ghp_" + "b".repeat(30)).includes("secret-token"));
});
