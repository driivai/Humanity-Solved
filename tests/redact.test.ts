import { describe, expect, it } from "vitest";
import {
  describeFindings,
  hasSecret,
  ibanValid,
  ipv6Valid,
  isPlaceholder,
  luhnValid,
  mergeFindings,
  redact,
  redactFields,
  REDACTION_TAG,
  type RedactionType,
} from "@/lib/redact";

const r = (s: string) => redact(s);
/** Asserts `input` is redacted to contain the tag for `type`, without the original value. */
function hides(input: string, value: string, type: RedactionType) {
  const out = r(input);
  expect(out.text, input).not.toContain(value);
  expect(out.text, input).toContain(REDACTION_TAG[type]);
  expect(out.findings.find((f) => f.type === type)?.count, input).toBeGreaterThan(0);
  // Idempotent: nothing more to find in redacted text.
  expect(r(out.text).findings, out.text).toEqual([]);
  expect(r(out.text).text).toBe(out.text);
}
function keeps(input: string) {
  const out = r(input);
  expect(out.text, input).toBe(input);
  expect(out.findings, input).toEqual([]);
}

describe("emails", () => {
  it("redacts addresses", () => {
    hides("mail me at jane.doe+lucy@gmail.com please", "jane.doe+lucy@gmail.com", "email");
    hides("Contact: J_Smith@Sub.Mail-Host.co.uk.", "J_Smith@Sub.Mail-Host.co.uk", "email");
    expect(r("a@b.io and c.d@e.org").findings).toEqual([{ type: "email", count: 2 }]);
  });
  it("leaves non-personal and example addresses, scoped packages and decorators", () => {
    keeps("git clone git@github.com:owner/repo.git");
    keeps("send to user@example.com or noreply@github.com");
    keeps("npm i @scope/pkg@1.2.3 and use @Component()");
    keeps("ssh root@localhost");
  });
});

describe("phone numbers (libphonenumber-js, international)", () => {
  it("redacts formatted numbers and numbers with context", () => {
    hides("call me at (415) 555-2671 tonight", "555-2671", "phone");
    hides("UK office: +44 20 7946 0958", "7946 0958", "phone");
    hides("Germany +49 30 901820", "901820", "phone");
    hides("my number is 415.555.2671.", "415.555.2671", "phone");
    hides("text me 4155552671", "4155552671", "phone");
    hides("+1-202-555-0143", "202-555-0143", "phone");
  });
  it("false positives: years, versions, prices, ids, dates, order numbers in code", () => {
    keeps("It broke in 2024 after upgrading from 2019.");
    keeps("Upgrade to v1.2.3 or 10.0.19041.1234 (Windows build).");
    keeps("It costs $1,234,567.89 or €4155552671.");
    keeps("Order 4155552671 shipped on 2024-01-15.");
    keeps("```\norder_id = 4155552671\ntotal = 2025550143\n```");
    keeps("Use `id=4155552671` in the query");
    keeps("Issue #4155552671 and PR/2025550143");
  });
  it("in code only clearly formatted numbers count", () => {
    hides("```\nconst support = \"+1 415 555 2671\";\n```", "415 555 2671", "phone");
  });
});

describe("payment cards (13–19 digits passing Luhn)", () => {
  it("redacts valid numbers in common formats", () => {
    hides("card 4111 1111 1111 1111 exp 12/29", "4111 1111 1111 1111", "card");
    hides("4111-1111-1111-1111", "4111-1111-1111-1111", "card");
    hides("amex 378282246310005", "378282246310005", "card");
    hides("5555555555554444", "5555555555554444", "card");
  });
  it("leaves Luhn failures, timestamps, mixed separators and long ids", () => {
    keeps("4111 1111 1111 1112");
    keeps("ts=1701619200000 and 1701619200000000");
    keeps("4111 1111-1111 1111");
    keeps("0000000000000000");
    keeps("12345678901234567890123");
    expect(luhnValid("4111111111111111")).toBe(true);
    expect(luhnValid("4111111111111112")).toBe(false);
  });
});

describe("US SSN", () => {
  it("redacts the dashed pattern and labelled numbers", () => {
    hides("my SSN is 123-45-6789", "123-45-6789", "id_number");
    hides("SSN: 123456789", "123456789", "id_number");
    hides("Social Security Number 123 45 6789", "123 45 6789", "id_number");
  });
  it("leaves invalid areas and look-alikes", () => {
    keeps("000-12-3456 and 666-12-3456 and 900-12-3456 and 123-00-4567");
    keeps("version 1.123-45-6789a");
  });
});

describe("IBANs (checksum-validated)", () => {
  it("redacts valid IBANs, compact or grouped", () => {
    hides("IBAN GB82 WEST 1234 5698 7654 32 please", "GB82 WEST 1234 5698 7654 32", "iban");
    hides("DE89370400440532013000", "DE89370400440532013000", "iban");
  });
  it("leaves strings that fail the checksum", () => {
    keeps("GB82 WEST 1234 5698 7654 33");
    keeps("ID AB12CDEFGHIJKLMNOP");
    expect(ibanValid("GB82WEST12345698765432")).toBe(true);
    expect(ibanValid("GB82WEST12345698765431")).toBe(false);
  });
});

describe("IP addresses", () => {
  it("redacts public IPv4 and IPv6", () => {
    hides("my server 8.8.4.4 refuses", "8.8.4.4", "ip");
    hides("from 203.0.113.42:8080", "203.0.113.42", "ip");
    hides("v6 2001:db8:85a3::8a2e:370:7334 here", "2001:db8:85a3::8a2e:370:7334", "ip");
    hides("2606:4700:4700:0000:0000:0000:0000:1111", "2606:4700", "ip");
  });
  it("keeps loopback, private, link-local and look-alikes", () => {
    keeps("localhost 127.0.0.1, router 192.168.1.1, 10.0.0.5, 172.16.0.1, 0.0.0.0, 255.255.255.0");
    keeps("::1 and fe80::1ff:fe23:4567:890a and fd00::1:2:3");
    keeps("version 1.2.3 and v1.2.3.4 and 1.2.3.4.5");
    keeps("time 12:30:45, MAC 00:1A:2B:3C:4D:5E, std::vector, a::b");
    expect(ipv6Valid("2001:db8::1")).toBe(true);
    expect(ipv6Valid("1::2::3")).toBe(false);
  });
});

describe("secrets", () => {
  // Fake fixtures, split so secret scanners do not mistake the source for real credentials.
  const cases: [string, string][] = [
    ["OpenAI", "sk-" + "proj-AbCdEfGhIjKlMnOpQrStUvWx1234567890"],
    ["OpenAI legacy", "sk-" + "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd"],
    ["Anthropic", "sk-" + "ant-api03-AbCdEfGhIjKlMnOpQrStUv_wxyz-0123456789"],
    ["GitHub", "ghp" + "_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"],
    ["GitHub PAT", "git" + "hub_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz"],
    ["AWS", "AKI" + "AQWERTYUIOPASDFGH"],
    ["Stripe", "sk_" + "live_51HabcdefghijklmnopQRSTUV"],
    ["Stripe restricted", "rk_" + "test_abcdefghijklmnop1234"],
    ["Slack", "xox" + "b-123456789012-1234567890123-AbCdEfGhIjKl"],
    ["Google", "AIz" + "aSyA-1234567890abcdefghijklmnopqrstu"],
    ["Google OAuth", "ya2" + "9.a0AfH6SMBabcdefghijklmnopqrstuvwxyz"],
    ["JWT", "eyJ" + "hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"],
    ["Supabase secret", "sb_" + "secret_abcdefghijklmnopqrstuvwx"],
    ["Supabase PAT", "sbp" + "_0123456789abcdef0123456789abcdef01234567"],
    ["Lucy agent key", "luc" + "y_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCd"],
    ["Lucy OAuth token", "luc" + "yat_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde"],
  ];
  it.each(cases)("redacts %s keys", (_name, key) => hides(`use ${key} here`, key, "secret"));

  it("redacts PEM private key blocks, terminated or not, and keeps a surrounding fence", () => {
    const pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234\nabcdEFGH==\n-----END RSA PRIVATE KEY-----"; // gitleaks:allow (fake fixture)
    const out = r(`key:\n\`\`\`\n${pem}\n\`\`\`\nend`);
    expect(out.text).toBe("key:\n```\n[secret removed]\n```\nend");
    expect(r("-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAA\n").text).toBe("[secret removed]");
    keeps("-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE\n-----END PUBLIC KEY-----");
  });

  it("redacts generic assignments, keeping the name", () => {
    expect(r("password=hunter22").text).toBe("password=[secret removed]");
    expect(r('DB_PASSWORD="s3cr3t!pass"').text).toBe('DB_PASSWORD="[secret removed]"');
    expect(r('{"api_key": "a1b2c3d4e5f6"}').text).toBe('{"api_key": "[secret removed]"}'); // gitleaks:allow (fake fixture)
    expect(r("client_secret: 9f8e7d6c5b4a").text).toBe("client_secret: [secret removed]"); // gitleaks:allow (fake fixture)
    expect(r("Authorization: Bearer abc123def456ghi").text).toBe("Authorization: Bearer [secret removed]");
  });

  it("leaves placeholders and code references (so example code isn't rejected)", () => {
    keeps('api_key = "YOUR_API_KEY"');
    keeps("password: string");
    keeps("token = getToken()");
    keeps("password=${DB_PASSWORD}");
    keeps("OPENAI_API_KEY=$OPENAI_API_KEY");
    keeps("api_key=process.env.OPENAI_API_KEY");
    keeps("Authorization: Bearer lucy_...");
    keeps("Authorization: Bearer <token>");
    keeps("password = '<your-password>'");
    keeps("secret_key=xxxxxxxx");
    keeps("AKIAIOSFODNN7EXAMPLE");
    keeps("The display prefix lucy_3fK9a1 is fine.");
    expect(isPlaceholder("hunter22")).toBe(false);
    expect(isPlaceholder("your_token_here")).toBe(true);
  });

  it("redacts secret URL query parameters and credentials with URL-safe tags", () => {
    expect(r("see https://api.example.org/v1?token=abc123def456&page=2").text).toBe(
      "see https://api.example.org/v1?token=%5Bsecret%20removed%5D&page=2",
    );
    for (const p of ["key", "secret", "password", "sig", "auth", "access_token", "api_key"]) {
      expect(r(`https://x.io/a?${p}=Zx9Yw8Vu7T`).findings, p).toEqual([{ type: "secret", count: 1 }]);
    }
    expect(r("https://admin:hunter22@db.example.org/x").text).toBe("https://admin:%5Bsecret%20removed%5D@db.example.org/x");
    keeps("https://maps.googleapis.com/maps/api/js?key=YOUR_API_KEY&callback=init");
    keeps("https://example.org/search?q=token&keyword=abc");
  });
});

describe("Markdown safety", () => {
  it("keeps fences (with info strings) and redacts inside them", () => {
    const input = "Try:\n\n```bash\nexport OPENAI_API_KEY=sk-proj-AbCdEfGhIjKlMnOpQrStUvWx1234567890\ncurl https://x.io\n```\n\nDone."; // gitleaks:allow (fake fixture)
    const out = r(input);
    expect(out.text).toBe("Try:\n\n```bash\nexport OPENAI_API_KEY=[secret removed]\ncurl https://x.io\n```\n\nDone.");
    expect(r("~~~~\nmail a@b.io\n~~~~").text).toBe("~~~~\nmail [email removed]\n~~~~");
  });
  it("an unclosed fence still redacts and keeps the opening line", () => {
    expect(r("```js\nconst k = 'sk-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd'").text).toBe("```js\nconst k = '[secret removed]'");
  });
  it("keeps link text and redacts secrets in link URLs so the link still parses", () => {
    expect(r("[the docs](https://x.io/a?token=abc123def456)").text).toBe("[the docs](https://x.io/a?token=%5Bsecret%20removed%5D)");
    expect(r("[mail](mailto:jane@gmail.com)").text).toBe("[mail](mailto:%5Bemail%20removed%5D)");
    expect(r("<https://x.io/?sig=QWERTY123456>").text).toBe("<https://x.io/?sig=%5Bsecret%20removed%5D>");
    // PII in link text is still redacted; the link structure stays.
    expect(r("[jane@gmail.com](https://x.io)").text).toBe("[[email removed]](https://x.io)");
  });
  it("trailing punctuation is not part of a URL", () => {
    expect(r("Go to https://x.io/?token=abc123def456.").text).toBe("Go to https://x.io/?token=%5Bsecret%20removed%5D."); // gitleaks:allow (fake fixture)
  });
  it("redacts inside inline code", () => {
    expect(r("set `password=hunter22` first").text).toBe("set `password=[secret removed]` first");
  });
});

describe("false-positive suite", () => {
  it("leaves ordinary technical text alone", () => {
    keeps("commit e83c5163316f89bfbde7d9ab23ca2e25604af290 and short sha 5163316");
    keeps("id 3f2504e0-4f89-11d3-9a0c-0305e82c3301");
    keeps("sha256: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08");
    keeps("Node 20.11.1, Python 3.12, Postgres 15.4, released 2023-10-02, port 5432");
    keeps("It costs $19.99/month or 1,299 EUR; budget 1000000.");
    keeps("```ts\nconst user = { id: 42, createdAt: 1701619200000, zip: '94107' };\n```");
    keeps("Error 0x80070005 at line 1234, col 56; exit code 137.");
    keeps("Use a password manager. Never share your token.");
    keeps("The api_key parameter is required. Set password: on the form.");
    keeps("[link](https://github.com/vercel/next.js/issues/41234567)");
  });
});

describe("result shape and helpers", () => {
  it("returns findings per type, in a stable order, and never the values", () => {
    const out = r("call (415) 555-2671 or mail a@b.io, key sk-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd");
    expect(out.findings).toEqual([
      { type: "phone", count: 1 },
      { type: "email", count: 1 },
      { type: "secret", count: 1 },
    ]);
    expect(JSON.stringify(out.findings)).not.toMatch(/415|a@b|sk-/);
    expect(hasSecret(out.findings)).toBe(true);
    expect(hasSecret([{ type: "email", count: 1 }])).toBe(false);
  });
  it("empty and null input", () => {
    expect(redact("")).toEqual({ text: "", findings: [] });
    expect(redact(null)).toEqual({ text: "", findings: [] });
  });
  it("mergeFindings and redactFields", () => {
    expect(mergeFindings([{ type: "email", count: 1 }], [{ type: "email", count: 2 }, { type: "ip", count: 1 }])).toEqual([
      { type: "email", count: 3 },
      { type: "ip", count: 1 },
    ]);
    const f = redactFields({ type: "link", url: "https://x.io/?token=abc123def456", title: "a@b.io", n: 1 }, ["url", "title"]); // gitleaks:allow (fake fixture)
    expect(f.value).toEqual({ type: "link", url: "https://x.io/?token=%5Bsecret%20removed%5D", title: "[email removed]", n: 1 });
    expect(f.findings).toEqual([{ type: "email", count: 1 }, { type: "secret", count: 1 }]);
  });
  it("describeFindings reads naturally", () => {
    expect(describeFindings([])).toBe("");
    expect(describeFindings([{ type: "phone", count: 1 }, { type: "email", count: 1 }])).toBe("1 phone number and 1 email");
    expect(describeFindings([{ type: "phone", count: 2 }, { type: "card", count: 1 }, { type: "secret", count: 3 }])).toBe(
      "2 phone numbers, 1 card number and 3 passwords or keys",
    );
  });
  it("handles large input quickly", () => {
    const big = "word 123 a.b c@d ".repeat(1500);
    const t = Date.now();
    redact(big);
    expect(Date.now() - t).toBeLessThan(1500);
  });
});
