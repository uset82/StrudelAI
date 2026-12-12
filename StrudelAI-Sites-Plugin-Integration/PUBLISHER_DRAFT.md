# StrudelAI privacy policy and service terms

**Owner review draft.** Bracketed items need verified information. Before publication, confirm that the descriptions match the production release and publish the two documents at separate, stable URLs.

## Draft privacy policy

Effective [date]. Carlos Carpio provides the StrudelAI plugin. Contact [private privacy contact] about how we handle your information. [Confirm the publisher address or other notices required for the release.]

**What the plugin uses.** When you connect a studio, we process an identifier from your sign-in provider, a temporary studio reference and the permissions you grant. These let us associate requests with your session and limit which studio they can affect.

The paired browser shares the pattern text for up to five instrument parts: drums, bass, melody, voice and effects. A request to read your studio can return all five parts to ChatGPT or Codex, even when your next edit is to one part. When the mixer is shared, the plugin can return tempo, each track’s gain, mute and solo settings, and the revision numbers that identify the state you are editing. A voice pattern is text; playback takes place in your studio.

**How the information moves.** The studio sends its shared state to our hosted pairing service. ChatGPT or Codex sends tool requests to that service and receives the requested patterns, settings or edit results. The service stores session state, proposed changes, request identifiers, timestamps and outcomes so it can deliver edits, avoid repeating them on retries, and report whether your browser applied them. We also process information needed to authenticate and rate-limit requests.

**Who receives it.** OpenAI receives the tool inputs and results in the product you use. The release uses Auth0 for musician sign-in and token issuance. ChatGPT Sites hosts the studio and pairing service. Neon stores pairing records, shared studio state, edit results and rate-limit records in AWS US East (Northern Virginia). The Neon project's configured point-in-time restore window is six hours. [Confirm other recipients, processing locations, log and backup retention, and additional uses before publication.]

**Your controls and retention.** You can disconnect the studio to revoke access and remove its active pairing record. The default pairing session expires after 20 minutes, an unused connection request after two minutes, and the browser connection after 30 seconds without a sync. The service cleans up expired session records during later pairing activity. A change you already applied can remain in the studio. Messages and tool results already in ChatGPT or Codex are subject to the controls of that product.

[Confirm the maximum retention periods for pairing records, edits, identifiers, operational logs, rate-limit records and backups. The session expiry times above describe access. Identify who deletes each category, when, and how to request access, correction or deletion through the private privacy contact. Verify deadlines, exceptions, and any notices required where the service is offered.]

## Draft service terms

Effective [date]. These terms govern use of the StrudelAI plugin provided by Carlos Carpio. For general help, use the [StrudelAI issue tracker](https://github.com/uset82/StrudelAI/issues). The plugin has no purchases, paid upgrades, or checkout.

**Using the studio.** Connect a studio you are authorized to control. Once you grant permission, requested pattern and mixer changes can affect that studio during the session. A change to a playing loop can be heard on the next cycle. When the studio is stopped, use **Run mix** to hear it. If your work has changed since a request was made, review the proposed change in the editor.

**Your material.** Use material you have permission to share and edit. Review the rights that apply to any samples or third-party material you use before publishing a track. [Specify the publisher’s verified terms for user contributions, generated output and any permission needed to operate the service. Add applicable software, sample or bank notices after license review.]

**Service and disputes.** [Specify the applicable eligibility and use conditions, support process, changes or termination, and any warranty, liability, dispute and governing-law terms the publisher has adopted. Confirm applicable consumer protections and notices for the release territories.]

## Release checks for the owner

- [ ] Verify the released public pairing flow in ChatGPT and Codex. The musician should approve a specific studio in the browser, and chat should receive a reference bound to the signed-in user. Confirm that authorization secrets stay out of chat and tool arguments. [Plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines/#42-data-collection)
- [ ] Verify the production data flow, recipients, retention periods, deletion procedure and contacts. Session expiry limits access. A deletion schedule for database records, logs and backups needs its own verification. [Privacy policy requirements](https://developers.openai.com/plugins/plugin-guidelines/#41-privacy-policy)
- [ ] Approve the two documents, replace every placeholder, and check the published URLs as a signed-out visitor. Use the verified publisher name and URLs in the submission. [Submission guide](https://developers.openai.com/plugins/deploy/submission/)
