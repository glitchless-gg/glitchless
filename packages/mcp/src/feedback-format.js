// What a report is, as Glitchless Cloud checks it too: its type, its impact, at most `chars` characters in all (message,
// task, expected, actual, tool and engine together), at most `perDay` a day (UTC) from one workspace.
export const FEEDBACK = {
  types: ['bug', 'friction', 'missing', 'idea'],
  impacts: ['blocked', 'worked_around', 'minor'],
  fields: ['message', 'task', 'expected', 'actual', 'tool', 'engine'],
  chars: 4000,
  perDay: 20,
  // tool and engine are a name each, on one line.
  short: { tool: 100, engine: 40 },
};

// Secrets an agent might paste with an error, replaced with [key removed] before a report goes anywhere: by this
// server before it makes a GitHub link or sends the report, and by Glitchless Cloud again when it keeps one.
// Glitchless's own keys (all but a game's public client token, gl_pub_), even run into a name (KEY_gl_ws_…); Stripe's
// and RevenueCat's sk_/rk_ keys and Stripe's webhook secrets; Anthropic's, OpenAI's and npm's tokens; AWS's access key
// IDs, and secret access keys named as such or standing alone (40 characters with both cases and a digit, / or +: never
// a hex hash or a long name); GitHub's
// and Slack's tokens; Discord and Slack webhook addresses; JWTs and bearer tokens; and private keys.
const NOT_KEY = '(?<![A-Za-z0-9])';
const GONE = '[key removed]';
// [pattern, what it becomes]: one with a name before the secret (secret_access_key=, Bearer) keeps the name.
export const SECRETS = [
  [new RegExp(`${NOT_KEY}gl_(?!pub_)[a-z]{2,6}_[A-Za-z0-9_-]{12,}`, 'g'), GONE],
  [new RegExp(`${NOT_KEY}(?:sk|rk)_[A-Za-z0-9_-]{16,}`, 'g'), GONE],
  [new RegExp(`${NOT_KEY}whsec_[A-Za-z0-9_-]{16,}`, 'g'), GONE],
  [new RegExp(`${NOT_KEY}sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}`, 'g'), GONE],
  [new RegExp(`${NOT_KEY}npm_[A-Za-z0-9]{20,}`, 'g'), GONE],
  [new RegExp(`${NOT_KEY}(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])`, 'g'), GONE],
  [/((?:aws_)?secret_?access_?key|AWS_SECRET[A-Z_]*)(["']?\s*[:=]\s*["']?)[A-Za-z0-9/+=]{30,}/gi, `$1$2${GONE}`],
  [/(?<![A-Za-z0-9/+=])(?=[A-Za-z0-9/+]{0,39}[A-Z])(?=[A-Za-z0-9/+]{0,39}[a-z])(?=[A-Za-z0-9/+]{0,39}[0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g, GONE],
  [new RegExp(`${NOT_KEY}(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})`, 'g'), GONE],
  [new RegExp(`${NOT_KEY}xox[abposr]-[A-Za-z0-9-]{10,}`, 'g'), GONE],
  [/https?:\/\/(?:[a-z]+\.)?discord(?:app)?\.com\/api\/webhooks\/[^\s"'<>)]+/gi, GONE],
  [/https?:\/\/hooks\.slack\.com\/[^\s"'<>)]+/gi, GONE],
  [new RegExp(`${NOT_KEY}eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}`, 'g'), GONE],
  [/(\bbearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi, `$1${GONE}`],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, GONE],
];
export const blank = (s) => (typeof s === 'string' ? SECRETS.reduce((out, [re, to]) => out.replace(re, to), s) : s);
