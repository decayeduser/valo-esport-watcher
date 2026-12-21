function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildErrorPageHtml(message: string, stderrTail: string): string {
  const safeMessage = escapeHtml(
    message.trim() || "The local hub backend failed to start.",
  );
  const safeStderr = escapeHtml(
    stderrTail.trim() || "No stderr output captured.",
  );

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Valo Univr - Hub Startup Failed</title>
  <style>
    * {
      box-sizing: border-box;
      border-radius: 0px;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: #000000;
      color: #FFFFFF;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    body {
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .panel {
      width: 100%;
      max-width: 720px;
      background: #1F1F1F;
      border: 1px solid #2B2B2B;
      padding: 24px;
      border-radius: 0px;
    }
    .kicker {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #FF9B22;
      margin: 0 0 8px 0;
    }
    h1 {
      font-size: 22px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #FFFFFF;
      margin: 0 0 12px 0;
    }
    .message {
      font-size: 14px;
      line-height: 1.5;
      color: #FFFFFF;
      margin: 0 0 16px 0;
    }
    .label {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #8C8C8C;
      margin: 0 0 8px 0;
    }
    pre {
      margin: 0 0 20px 0;
      padding: 12px;
      background: #000000;
      border: 1px solid #2B2B2B;
      border-left: 3px solid #D9383A;
      color: #D9383A;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      line-height: 1.45;
      max-height: 260px;
      overflow: auto;
      white-space: pre-wrap;
      word-break: break-word;
      border-radius: 0px;
    }
    .actions {
      display: flex;
      gap: 12px;
      flex-wrap: wrap;
    }
    button {
      appearance: none;
      height: 36px;
      padding: 0 16px;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      cursor: pointer;
      border-radius: 0px;
    }
    .btn-primary {
      background: #FF9B22;
      color: #000000;
      border: 1px solid #FF9B22;
    }
    .btn-primary:hover {
      background: #E68612;
      border-color: #E68612;
    }
    .btn-primary:disabled {
      opacity: 0.6;
      cursor: wait;
    }
    .btn-secondary {
      background: #1F1F1F;
      color: #FFFFFF;
      border: 1px solid #404040;
    }
    .btn-secondary:hover {
      background: #2A2A2A;
    }
  </style>
</head>
<body>
  <main class="panel" role="alert">
    <p class="kicker">Backend Error</p>
    <h1>Hub Startup Failed</h1>
    <p class="message">${safeMessage}</p>
    <p class="label">Stderr Tail</p>
    <pre>${safeStderr}</pre>
    <div class="actions">
      <button id="retry-btn" class="btn-primary" type="button">Retry</button>
      <button id="logs-btn" class="btn-secondary" type="button">View Logs</button>
    </div>
  </main>
  <script>
    (function () {
      const retryBtn = document.getElementById("retry-btn");
      const logsBtn = document.getElementById("logs-btn");
      if (retryBtn) {
        retryBtn.addEventListener("click", function () {
          retryBtn.setAttribute("disabled", "true");
          retryBtn.textContent = "Retrying...";
          const shell = window.valoDesktopShell;
          if (shell && typeof shell.retryHubStart === "function") {
            shell.retryHubStart().catch(function () {
              retryBtn.removeAttribute("disabled");
              retryBtn.textContent = "Retry";
            });
          } else {
            retryBtn.removeAttribute("disabled");
            retryBtn.textContent = "Retry";
          }
        });
      }
      if (logsBtn) {
        logsBtn.addEventListener("click", function () {
          const shell = window.valoDesktopShell;
          if (shell && typeof shell.openLogsFolder === "function") {
            shell.openLogsFolder().catch(function () {});
          }
        });
      }
    })();
  </script>
</body>
</html>`;
}
