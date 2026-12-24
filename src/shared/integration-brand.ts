// Which service an integration (MCP server) belongs to, so a client can show its logo. Worked out from what the entry
// itself says, on the device: nothing is looked up, so no website learns what a person has connected.
// The logos are files named after these ids (apps/desktop/src/assets/brands).

/** For each brand, what tells it: one with a dot is a domain (its subdomains count), the others are words of a name. */
const BRANDS = {
  airtable: ["airtable.com", "airtable"],
  asana: ["asana.com", "asana"],
  atlassian: ["atlassian.com", "atlassian.net", "atlassian"],
  aws: ["amazonaws.com", "aws.amazon.com", "api.aws", "aws", "awslabs"],
  bitbucket: ["bitbucket.org", "bitbucket"],
  blender: ["blender"],
  box: ["box.com"],
  brave: ["brave.com", "brave-search"],
  chrome: ["chrome", "chrome-devtools"],
  circleci: ["circleci.com", "circleci"],
  clickhouse: ["clickhouse.com", "clickhouse.cloud", "clickhouse"],
  clickup: ["clickup.com", "clickup"],
  cloudflare: ["cloudflare.com", "cloudflare"],
  coda: ["coda.io"],
  confluence: ["confluence"],
  // By its address alone: "context" is a word anyone may name a server.
  "context-dev": ["context.dev"],
  datadog: ["datadoghq.com", "datadoghq.eu", "datadog"],
  discord: ["discord.com", "discord"],
  docker: ["docker.com", "docker"],
  dropbox: ["dropbox.com", "dropbox"],
  exa: ["exa.ai", "exa"],
  figma: ["figma.com", "figma"],
  firebase: ["firebase.google.com", "firebase"],
  firecrawl: ["firecrawl.dev", "firecrawl"],
  framer: ["framer.com", "framer"],
  github: ["github.com", "githubcopilot.com", "github"],
  gitlab: ["gitlab.com", "gitlab"],
  google: ["google.com", "googleapis.com", "google", "google-workspace"],
  "google-calendar": ["calendar.google.com", "calendarmcp.googleapis.com", "google-calendar", "gcal"],
  "google-cloud": ["cloud.google.com", "google-cloud", "gcloud", "gcp"],
  "google-drive": ["drive.google.com", "drivemcp.googleapis.com", "google-drive", "gdrive"],
  "google-gmail": ["mail.google.com", "gmailmcp.googleapis.com", "gmail"],
  grafana: ["grafana.com", "grafana.net", "grafana"],
  "hugging-face": ["huggingface.co", "hf.co", "huggingface", "hugging-face"],
  intercom: ["intercom.com", "intercom"],
  jira: ["jira"],
  kubernetes: ["kubernetes", "k8s"],
  linear: ["linear.app", "linear"],
  microsoft: ["microsoft.com", "microsoft", "ms-365", "office-365"],
  miro: ["miro.com", "miro"],
  mobbin: ["mobbin.com", "mobbin"],
  monday: ["monday.com"],
  mongodb: ["mongodb.com", "mongodb", "mongo"],
  mysql: ["mysql"],
  n8n: ["n8n.cloud", "n8n"],
  neon: ["neon.tech", "neon.com", "neondatabase"],
  netlify: ["netlify.com", "netlify.app", "netlify"],
  notion: ["notion.com", "notion.so", "notion", "notionhq"],
  obsidian: ["obsidian"],
  paypal: ["paypal.com", "paypal"],
  perplexity: ["perplexity.ai", "perplexity"],
  playwright: ["playwright"],
  postgresql: ["postgres", "postgresql"],
  posthog: ["posthog.com", "posthog"],
  prisma: ["prisma.io", "prisma"],
  railway: ["railway.com", "railway.app", "railway"],
  reddit: ["reddit.com", "reddit"],
  redis: ["redis.io", "redis"],
  resend: ["resend.com", "resend"],
  revenuecat: ["revenuecat.com", "revenuecat.ai", "revenuecat"],
  salesforce: ["salesforce.com", "salesforce"],
  sentry: ["sentry.dev", "sentry.io", "sentry"],
  shopify: ["shopify.com", "myshopify.com", "shopify"],
  slack: ["slack.com", "slack"],
  snowflake: ["snowflakecomputing.com", "snowflake"],
  storybook: ["storybook"],
  stripe: ["stripe.com", "stripe"],
  supabase: ["supabase.com", "supabase"],
  tavily: ["tavily.com", "tavily"],
  telegram: ["telegram.org", "telegram"],
  terraform: ["terraform.io", "terraform"],
  threads: ["threads.com", "threads.net", "threads"],
  todoist: ["todoist.com", "todoist.net", "todoist"],
  trello: ["trello.com", "trello"],
  twilio: ["twilio.com", "twilio"],
  // Context7 is Upstash's.
  upstash: ["upstash.com", "context7.com", "upstash", "context7"],
  vercel: ["vercel.com", "vercel"],
  whatsapp: ["whatsapp.com", "whatsapp"],
  x: ["x.com", "twitter.com", "twitter", "x-search"],
  youtube: ["youtube.com", "youtube"],
  zapier: ["zapier.com", "zapier"],
  zendesk: ["zendesk.com", "zendesk"],
  zoom: ["zoom.us", "zoom.com"],
} as const satisfies Record<string, readonly string[]>;

export type IntegrationBrand = keyof typeof BRANDS;

export const INTEGRATION_BRANDS = Object.keys(BRANDS) as readonly IntegrationBrand[];

// The longest first, so `google-drive` is Drive and not Google.
const MARKS = INTEGRATION_BRANDS.flatMap((brand) => BRANDS[brand].map((mark) => ({ brand, mark }))).sort((a, b) => b.mark.length - a.mark.length);
const DOMAINS = MARKS.filter(({ mark }) => mark.includes("."));
const WORDS = MARKS.filter(({ mark }) => !mark.includes("."));

const hostOf = (address: string): string => (URL.canParse(address) ? new URL(address).hostname : "");

const byHost = (host: string): IntegrationBrand | undefined => DOMAINS.find(({ mark }) => host === mark || host.endsWith(`.${mark}`))?.brand;

/** By whole words: `mcp-server-postgres` is PostgreSQL, `linearize` is not Linear. */
function byWords(text: string): IntegrationBrand | undefined {
  const words = `-${text.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-`;
  return WORDS.find(({ mark }) => words.includes(`-${mark}-`))?.brand;
}

/**
 * The service an integration belongs to, or nothing for one that is not known. A known address decides; then the name
 * it was given, a host of the service's name (a self-hosted `gitlab.example.com`), and for a local command the package
 * it runs (paths and options say nothing about the service).
 */
export function integrationBrand(server: {
  readonly name: string;
  readonly url?: string;
  readonly command?: string;
  readonly args?: readonly string[];
}): IntegrationBrand | undefined {
  const args = server.args ?? [];
  const hosts = [server.url ?? "", ...args].map(hostOf).filter(Boolean);
  const packages = args.filter((arg) => /^[@\w]/.test(arg) && !arg.includes("://"));
  // Docker as the command only runs the server.
  const program = (server.command ?? "").split(/[\\/]/).at(-1) ?? "";
  const texts = [server.name, ...hosts, ...packages, program === "docker" ? "" : program];
  return firstOf(hosts, byHost) ?? firstOf(texts, byWords);
}

function firstOf<T>(items: readonly string[], find: (item: string) => T | undefined): T | undefined {
  for (const item of items) {
    const found = find(item);
    if (found !== undefined) return found;
  }
  return undefined;
}
