const escapeText = (text) =>
  String(text).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

export default function verificationEmail(code, purpose, name) {
  const reset = purpose === "reset";
  const title = reset ? "Reset your password" : "Verify your email";
  const subject = reset
    ? "Reset your MyZoneDeals password"
    : "Verify your MyZoneDeals account";
  const instruction = reset
    ? "Enter this code on the password reset page to choose a new password."
    : "Enter this code on the verification page to finish creating your MyZoneDeals account.";
  const notice = reset
    ? "If you didn’t request a reset, ignore this email. Your password hasn’t changed."
    : "If you didn’t create this account, you can ignore this email.";
  const greeting = name
    ? "Hi " + String(name).trim().split(/\s+/)[0] + ","
    : "Hello,";
  const text = [
    title,
    greeting,
    instruction,
    code,
    "This code expires in 5 minutes. Never share it with anyone.",
    notice,
    "MyZoneDeals",
  ].join("\n\n");
  const origins = (process.env.ORIGIN || "")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""));
  const site =
    origins.find((origin) => origin.startsWith("https://")) || origins[0];
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${subject}</title></head>
<body style="margin:0;background:#f1f5f8;color:#172839;font-family:Poppins,Arial,sans-serif">
<div style="display:none;max-height:0;overflow:hidden">Your one-time code expires in five minutes. Keep it private.</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" cellspacing="0" cellpadding="0" width="100%" style="max-width:528px;background:white;border:1px solid #dae3ea;border-top:4px solid #078474;border-radius:4px">
<tr><td style="padding:24px;border-bottom:1px solid #e4ebef">
<img src="${escapeText(site)}/myzonedeals-logo.png" alt="MyZoneDeals" width="190" style="display:block;width:190px;max-width:100%;height:auto;border:0">
</td></tr>
<tr><td style="padding:28px 24px;font-size:15px;line-height:1.65">
<h1 style="font-size:22px;margin:0 0 20px;font-weight:600">${title}</h1>
<p style="margin:0 0 8px">${escapeText(greeting)}</p><p style="margin:0">${instruction}</p>
<div style="margin:22px 0;padding:18px 6px;text-align:center;border:1px solid #bce4db;background:#edf9f6;border-radius:4px">
<div style="font-size:12px;color:#37645e">Your one-time code</div>
<div dir="ltr" style="font:bold 31px/1.65 monospace;color:#085e55;letter-spacing:6px">${code}</div>
<div style="font-size:13px;color:#37645e">Expires in 5 minutes</div></div>
<p style="margin:0;font-size:13px;color:#44596c">Never share this code. MyZoneDeals support will never ask for it.</p>
</td></tr><tr><td style="padding:18px 24px;border-top:1px solid #e4ebef;font-size:12px;line-height:1.6;color:#536577">${notice}</td></tr>
</table></td></tr></table></body></html>`;
  return { subject, html, text };
}
