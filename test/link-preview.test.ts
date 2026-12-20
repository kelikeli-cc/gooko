import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { createLinkPreviewFetcher, isPrivateOrReservedIp, isSafePreviewUrl, parseLinkPreviewHtml } = require("../apps/desktop/electron/link-preview.ts");

describe("desktop link preview helper", () => {
  it("accepts public http/https URLs and blocks loopback, private IPs, local domains, and non-http schemes", () => {
    assert.equal(isSafePreviewUrl("https://docs.devin.ai/product-guides/creating-playbooks"), true);
    assert.equal(isSafePreviewUrl("http://example.com/path"), true);
    assert.equal(isSafePreviewUrl("file:///etc/passwd"), false);
    assert.equal(isSafePreviewUrl("javascript:alert(1)"), false);
    assert.equal(isSafePreviewUrl("http://localhost:3000/app"), false);
    assert.equal(isSafePreviewUrl("http://127.0.0.1:8080"), false);
    assert.equal(isSafePreviewUrl("http://192.168.1.10/status"), false);
    assert.equal(isSafePreviewUrl("http://[::1]:5173"), false);
    assert.equal(isSafePreviewUrl("https://host.local/dashboard"), false);
    assert.equal(isSafePreviewUrl("http://localhost./"), false);
    assert.equal(isSafePreviewUrl("https://host.local./dashboard"), false);
    assert.equal(isSafePreviewUrl("https://router.home.arpa/"), false);
    assert.equal(isSafePreviewUrl("https://user:pass@example.com/secret"), false);
  });

  it("extracts OpenGraph metadata, resolves relative image/favicon URLs, and decodes entities without double-decoding", () => {
    const html = `<!doctype html>
      <html>
        <head>
          <title>Fallback Title</title>
          <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
          <link rel="icon" href="/favicon.png" type="image/png" />
          <meta property="og:site_name" content="Devin Docs" />
          <meta property="og:title" content="Creating Playbooks &amp; Guides &amp;lt;beta&amp;gt;" />
          <meta property="og:description" content="Create Devin playbooks in the web app &quot;fast&quot;." />
          <meta property="og:image" content="/og/playbooks.png" />
        </head>
        <body>Ignored</body>
      </html>`;
    const parsed = parseLinkPreviewHtml(html, "https://docs.devin.ai/product-guides/creating-playbooks");
    assert.deepEqual(parsed, {
      url: "https://docs.devin.ai/product-guides/creating-playbooks",
      host: "docs.devin.ai",
      siteName: "Devin Docs",
      title: "Creating Playbooks & Guides &lt;beta&gt;",
      description: 'Create Devin playbooks in the web app "fast".',
      image: "https://docs.devin.ai/og/playbooks.png",
      favicon: "https://docs.devin.ai/favicon.png",
    });
  });

  it("blocks SSRF redirects to loopback/private hosts and inlines safe OG images as data URLs", async () => {
    const fetcher = createLinkPreviewFetcher(
      async (url: string) => {
        if (url === "https://attacker.example/redir") {
          return {
            status: 302,
            ok: false,
            url,
            headers: new Headers({ location: "http://127.0.0.1:8080/secret" }),
          };
        }
        if (url === "https://example.com/with-img") {
          return {
            status: 200,
            ok: true,
            url,
            headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
            text: async () => '<head><meta property="og:title" content="With Img" /><meta property="og:image" content="/cover.png" /></head>',
          };
        }
        if (url === "https://example.com/cover.png") {
          return {
            status: 200,
            ok: true,
            url,
            headers: new Headers({ "content-type": "image/png" }),
            arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer,
          };
        }
        return { status: 404, ok: false, url, headers: new Headers() };
      },
      { lookup: null },
    );

    assert.equal(await fetcher("https://attacker.example/redir"), null);
    const preview = await fetcher("https://example.com/with-img");
    assert.equal(preview?.title, "With Img");
    assert.equal(preview?.image?.startsWith("data:image/png;base64,"), true);
  });

  it("caches fetched previews and ignores non-HTML or blocked URLs", async () => {
    let calls = 0;
    const fetcher = createLinkPreviewFetcher(
      async (url: string) => {
        calls += 1;
        return {
          ok: true,
          url,
          headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
          text: async () => "<head><title>Example</title></head>",
        };
      },
      { lookup: null },
    );

    assert.equal(await fetcher("http://127.0.0.1:8080"), null);
    assert.equal(calls, 0);

    const first = await fetcher("https://example.com/doc");
    const second = await fetcher("https://example.com/doc");
    assert.equal(calls, 1);
    assert.equal(first?.title, "Example");
    assert.deepEqual(second, first);
  });

  it("handles '>' inside quoted attributes, ignores commented-out meta tags, and decodes extended HTML5 entities", () => {
    const html = `<head>
      <!-- <meta property="og:title" content="Commented Trap" /> -->
      <meta property="og:title" content="React 19 &mdash; A > B &amp; C&rsquo;s Caf&eacute;&hellip;" />
      <meta property="og:description" content="&ldquo;Quoted&rdquo; &copy; 2026 &mdash; &euro;10 &infin;" />
    </head>`;
    const parsed = parseLinkPreviewHtml(html, "https://example.com/post");
    assert.equal(parsed.title, "React 19 \u2014 A > B & C\u2019s Caf\u00e9\u2026");
    assert.equal(parsed.description, "\u201cQuoted\u201d \u00a9 2026 \u2014 \u20ac10 \u221e");
  });

  it("blocks domains whose DNS resolves to private, loopback, CGNAT, or IPv4-mapped/transitional IPv6 addresses", async () => {
    assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
    assert.equal(isPrivateOrReservedIp("10.0.0.5"), true);
    assert.equal(isPrivateOrReservedIp("169.254.169.254"), true);
    assert.equal(isPrivateOrReservedIp("100.64.0.1"), true);
    assert.equal(isPrivateOrReservedIp("::1"), true);
    assert.equal(isPrivateOrReservedIp("::ffff:127.0.0.1"), true);
    assert.equal(isPrivateOrReservedIp("2002:7f00:1::1"), true); // 6to4
    assert.equal(isPrivateOrReservedIp("64:ff9b::127.0.0.1"), true); // NAT64 (RFC 6052)
    assert.equal(isPrivateOrReservedIp("2001:0::1"), true); // Teredo
    assert.equal(isPrivateOrReservedIp("93.184.216.34"), false);
    assert.equal(isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946"), false);
    // Proxy TUN fake-IP range (198.18.0.0/15) must remain allowed so macOS proxy setups keep working.
    assert.equal(isPrivateOrReservedIp("198.18.0.1"), false);

    let fetched = 0;
    const fetcher = createLinkPreviewFetcher(
      async (url: string) => {
        fetched += 1;
        return {
          ok: true,
          url,
          headers: new Headers({ "content-type": "text/html" }),
          text: async () => "<head><title>Secret</title></head>",
        };
      },
      {
        lookup: async (host: string) => (host === "rebind.example.com" ? [{ address: "127.0.0.1", family: 4 }] : [{ address: "93.184.216.34", family: 4 }]),
      },
    );

    assert.equal(await fetcher("https://rebind.example.com/"), null);
    assert.equal(fetched, 0);
    const ok = await fetcher("https://public.example.com/");
    assert.equal(ok?.title, "Secret");
    assert.equal(fetched, 1);
  });
  describe("the fake-IP range (198.18.0.0/15) is for resolved names only", () => {
    const page = (url: string) => ({
      status: 200,
      ok: true,
      url,
      headers: new Headers({ "content-type": "text/html" }),
      text: async () => "<head><title>Behind the proxy</title></head>",
    });

    it("a URL whose host is a literal in the range is refused, in every form the URL parser accepts", async () => {
      for (const url of [
        "http://198.18.0.5/",
        "https://198.19.255.254/x",
        "http://198.18.0.5./",
        "http://3323068421/", // 198.18.0.5 as one number
        "http://0xc6.0x12.0.5/",
        "http://[::ffff:198.18.0.5]/",
        "http://[::ffff:c612:5]/",
        "http://[64:ff9b::198.18.0.5]/",
      ]) {
        assert.equal(isSafePreviewUrl(url), false, url);
      }
      let fetched = 0;
      let looked = 0;
      const fetcher = createLinkPreviewFetcher(
        async (url: string) => {
          fetched += 1;
          return page(url);
        },
        {
          lookup: async () => {
            looked += 1;
            return [{ address: "198.18.0.5", family: 4 }];
          },
        },
      );
      assert.equal(await fetcher("http://198.18.0.5/"), null);
      assert.equal(await fetcher("http://[::ffff:198.18.0.5]/"), null);
      assert.deepEqual([fetched, looked], [0, 0]);
    });

    it("a host name that resolves into the range is fetched", async () => {
      const fetched: string[] = [];
      const fetcher = createLinkPreviewFetcher(
        async (url: string) => {
          fetched.push(url);
          return page(url);
        },
        { lookup: async () => [{ address: "198.18.0.5", family: 4 }] },
      );
      assert.equal((await fetcher("https://news.example.com/a"))?.title, "Behind the proxy");
      assert.deepEqual(fetched, ["https://news.example.com/a"]);
    });

    it("a redirect to a literal in the range is refused", async () => {
      for (const location of ["http://198.18.0.5/admin", "http://[::ffff:198.18.0.5]/admin", "//3323068421/admin"]) {
        const fetched: string[] = [];
        const fetcher = createLinkPreviewFetcher(
          async (url: string) => {
            fetched.push(url);
            if (url === "https://start.example.com/") return { status: 302, ok: false, url, headers: new Headers({ location }), text: async () => "" };
            return page(url);
          },
          { lookup: async () => [{ address: "198.18.0.7", family: 4 }] },
        );
        assert.equal(await fetcher("https://start.example.com/"), null, location);
        assert.deepEqual(fetched, ["https://start.example.com/"], location);
      }
    });
  });
});
