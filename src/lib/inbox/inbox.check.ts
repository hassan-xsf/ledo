import "@/lib/load-env";
import assert from "node:assert/strict";
import { bounceReason, bouncedRecipients, isAutoReply, isBounce, isDelayNotice, parseHeaders, snippetOf } from "./index";

const dsn = [
  "From: Mail Delivery Subsystem <MAILER-DAEMON@googlemail.com>",
  'Content-Type: multipart/report; report-type=delivery-status;',
  '\tboundary="b1"',
  "Subject: Delivery Status Notification (Failure)",
  "",
  "--b1",
  "Content-Type: message/delivery-status",
  "",
  "Final-Recipient: rfc822; Info@Foo-Landscaping.com",
  "Action: failed",
  "Status: 5.1.1",
  "Diagnostic-Code: smtp; 550 5.1.1 The email account does not exist",
  "--b1--",
].join("\r\n");
const h = parseHeaders(dsn);
assert.match(h.get("content-type")![0], /report-type=delivery-status; boundary/);
assert.ok(isBounce(h, "mailer-daemon@googlemail.com"));
assert.deepEqual(bouncedRecipients(dsn, h), ["info@foo-landscaping.com"]);
assert.equal(bounceReason(dsn), "550 5.1.1 The email account does not exist");
assert.ok(!isDelayNotice(dsn, "Delivery Status Notification (Failure)"));
// Gmail "Delivery incomplete … will retry": not a bounce yet.
const delay = dsn.replace("Action: failed", "Action: delayed").replace("Status: 5.1.1", "Status: 4.4.1");
assert.ok(isDelayNotice(delay, "Delivery Status Notification (Delay)"));
assert.ok(isDelayNotice(delay, ""));

// Exim: X-Failed-Recipients header.
const exim = "From: Mail Delivery System <Mailer-Daemon@mx.host.com>\r\nX-Failed-Recipients: bob@acme.com\r\nSubject: Mail delivery failed\r\n\r\nbody mentions hello@kyne.dev";
assert.deepEqual(bouncedRecipients(exim, parseHeaders(exim)), ["bob@acme.com"]);

// No DSN fields: any body address, minus our own and the daemon.
const plain = "From: postmaster@mx.acme.com\r\nSubject: Undeliverable\r\n\r\nYour message to <jo=\r\nhn@acme.com> from hello@kyne.dev could not be delivered. postmaster@mx.acme.com";
assert.deepEqual(bouncedRecipients(plain, parseHeaders(plain), new Set(["hello@kyne.dev"])), ["john@acme.com"]);

// A real reply is not a bounce or an auto-reply.
const reply = parseHeaders("From: Jo <jo@acme.com>\r\nIn-Reply-To: <x@kyne.dev>\r\nSubject: Re: your demo\r\n\r\nLooks great");
assert.ok(!isBounce(reply, "jo@acme.com"));
assert.ok(!isAutoReply(reply, "Re: your demo"));

assert.ok(isAutoReply(parseHeaders("Auto-Submitted: auto-replied\r\n\r\n"), "Re: hi"));
assert.ok(!isAutoReply(parseHeaders("Auto-Submitted: no\r\n\r\n"), "Re: hi"));
assert.ok(isAutoReply(new Map(), "Automatic reply: I rebuilt your website"));
assert.ok(isAutoReply(new Map(), "Out of Office: back Monday"));
assert.ok(isAutoReply(new Map(), "Auto-Reply"));

assert.equal(snippetOf("Sounds good, call me.\n\nOn Tue, Hassan <hello@kyne.dev> wrote:\n> Hey"), "Sounds good, call me.");
assert.equal(snippetOf("Yes please\n> quoted"), "Yes please");
console.log("inbox checks passed");
