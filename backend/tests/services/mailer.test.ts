const sendMail = jest.fn(async (_message: any) => ({}));
jest.mock("nodemailer", () => ({ __esModule: true, default: { createTransport: () => ({ sendMail }) } }));
jest.mock("../../src/services/smtpSettingsService", () => ({
  getEffectiveSmtpConfig: async () => ({
    enabled: true, host: "smtp.example.com", port: 465, secure: true, username: "u", password: "p", fromEmail: "from@example.com",
  }),
}));

import { sendAlertEmail } from "../../src/services/mailer";

describe("sendAlertEmail", () => {
  it("hides a shared digest's recipients from each other", async () => {
    await sendAlertEmail("a@example.com, b@example.com", "s", "h", "t");
    expect(sendMail).toHaveBeenLastCalledWith(expect.objectContaining({ to: "from@example.com", bcc: "a@example.com, b@example.com" }));
  });

  it("addresses a single recipient directly", async () => {
    await sendAlertEmail("a@example.com", "s", "h", "t");
    expect(sendMail.mock.calls.at(-1)![0]).toMatchObject({ to: "a@example.com" });
    expect(sendMail.mock.calls.at(-1)![0].bcc).toBeUndefined();
  });
});
