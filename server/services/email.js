const nodemailer = require("nodemailer");

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: process.env.SMTP_PORT,
  secure: false,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

async function sendOtp(toEmail, firstName, otp) {
  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM,
      to: toEmail,
      subject: "Your OpenClaw Portal verification code",
      html: `
        <div style="font-family:monospace;max-width:420px;margin:auto;padding:32px;background:#111;color:#f0f0f5;border-radius:12px">
          <div style="font-size:28px;margin-bottom:8px">🦞</div>
          <h2 style="color:#e8ff47;margin:0 0 16px">Hi ${firstName},</h2>
          <p style="color:#aaa;margin-bottom:24px">Your verification code for OpenClaw Office Portal:</p>
          <div style="font-size:36px;letter-spacing:10px;color:#e8ff47;font-weight:700;margin-bottom:24px">${otp}</div>
          <p style="color:#666;font-size:12px">Expires in 10 minutes. Do not share this code.</p>
        </div>
      `,
    });
  } catch (err) {
    console.warn(
      "Email send failed (SMTP not configured):",
      err.code || err.message,
    );
    console.log(`OTP for ${toEmail}: ${otp}`);
  }
}

module.exports = { sendOtp };
