# Privacy and diagnostics

T3 Code does not send product usage statistics or feedback reports to T3 Code. OpenTelemetry export is disabled, including when export addresses are set in the environment. The desktop and web app keep their diagnostic data local.

The diagnostics page shows local resource usage and logs. Optional agent feedback reports are stored on the selected local server. They can include part of a conversation if you choose to include it.

Agent providers and integrations still use their own services when you use their features. For example, a Codex task can send the prompt and relevant context to OpenAI.
