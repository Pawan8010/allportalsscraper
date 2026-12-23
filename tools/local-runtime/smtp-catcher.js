// A minimal local SMTP server for testing alert emails without sending real
// mail. Accepts any login and saves each message to .\mail-outbox\*.eml.
//   node smtp-catcher.js [port]   (default 2525)
const net = require("net");
const fs = require("fs");
const path = require("path");

const port = Number(process.argv[2] || 2525);
const outbox = path.join(__dirname, "mail-outbox");
fs.mkdirSync(outbox, { recursive: true });

net
  .createServer((socket) => {
    let buffer = "";
    let inData = false;
    let message = "";
    let envelope = { from: "", to: [] };
    const reply = (line) => socket.write(`${line}\r\n`);
    reply("220 localhost test SMTP ready");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index;
      while ((index = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            const file = path.join(outbox, `${Date.now()}.eml`);
            fs.writeFileSync(file, `X-Envelope-From: ${envelope.from}\r\nX-Envelope-To: ${envelope.to.join(", ")}\r\n${message}`);
            console.log(`saved ${file} for ${envelope.to.join(", ")}`);
            message = "";
            envelope = { from: "", to: [] };
            reply("250 OK queued");
          } else {
            message += `${line.startsWith("..") ? line.slice(1) : line}\r\n`;
          }
          continue;
        }
        const command = line.slice(0, 4).toUpperCase();
        if (command === "EHLO") {
          socket.write("250-localhost\r\n250-AUTH PLAIN LOGIN\r\n250 SIZE 10485760\r\n");
        } else if (command === "HELO") reply("250 localhost");
        else if (command === "AUTH") {
          if (/^AUTH LOGIN/i.test(line) && line.trim().split(" ").length === 2) reply("334 VXNlcm5hbWU6");
          else reply("235 Authentication successful");
        } else if (command === "MAIL") {
          envelope.from = line.replace(/^MAIL FROM:\s*/i, "");
          reply("250 OK");
        } else if (command === "RCPT") {
          envelope.to.push(line.replace(/^RCPT TO:\s*/i, ""));
          reply("250 OK");
        } else if (command === "DATA") {
          inData = true;
          reply("354 End data with <CR><LF>.<CR><LF>");
        } else if (command === "QUIT") {
          reply("221 Bye");
          socket.end();
        } else if (command === "RSET" || command === "NOOP") reply("250 OK");
        else if (/^[A-Za-z0-9+/=]+$/.test(line)) {
          // AUTH LOGIN username / password lines.
          reply(socket.authStep ? "235 Authentication successful" : "334 UGFzc3dvcmQ6");
          socket.authStep = !socket.authStep;
        } else reply("250 OK");
      }
    });
  })
  .listen(port, "127.0.0.1", () => console.log(`test SMTP listening on 127.0.0.1:${port}, saving to ${outbox}`));
