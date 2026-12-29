import axios from "axios";

export const sendEmail = async (to, subject, html, textContent) => {
  try {
    await axios.post(
      "https://api.brevo.com/v3/smtp/email",
      {
        sender: {
          name: "MyZoneDeals",
          email: process.env.BREVO_SENDER,
        },

        to: [
          {
            email: to,
          },
        ],

        subject,
        htmlContent: html,
        textContent,
      },
      {
        timeout: 12000,
        headers: {
          "api-key": process.env.BREVO_API_KEY,
          "Content-Type": "application/json",
        },
      },
    );
  } catch (error) {
    throw Object.assign(new Error("Email delivery failed"), {
      status: 503,
      publicMessage: "Could not send email. Please request a new code shortly.",
    });
  }
};
