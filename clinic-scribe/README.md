# ServeQ consultation scribe

Open **Doctor dashboard → Open scribe** on a linked visit. Choose **Record consultation** or **Use notes**. **Manual entry** is always available. The admin test workspace uses fictional details and ends at preview.

## Local admin preview

Developers can run the same speech and classification image in Docker. Only the owner of an admin test clinic can use this mode. Keep all test details fictional. Audio and transcript text stay on the development server and its local container. The configured MongoDB database still records the consent decision and session metadata.

1. In the repository's ignored `.env`, set `NODE_ENV=development`. Generate a separate secret with `openssl rand -hex 32` and set `SCRIBE_DEV_PREVIEW_TOKEN` to that value. Leave `SCRIBE_INTERNAL_ADDRESS`, `SCRIBE_SERVICE_TOKEN` and `SCRIBE_CLINIC_ID` unset.
2. Start Docker and run `npm run scribe:preview` from the project root. The first build downloads the model weights. Use `npm run scribe:preview -- --build` to rebuild after service changes. The container listens on the host at `127.0.0.1:19161`. Only the ServeQ API connects to it.
3. Restart the development API after editing `.env`. Run `npm run check:scribe -- --live` to verify the loaded languages. Open a test visit, select a language, confirm both checkboxes and choose **Start recording**. If the container was still loading when you opened the visit, choose **Try again**.
4. Run `npm run scribe:preview:stop` when finished. Remove the preview token and restart the API to disable the preview configuration.

Production ignores the development token. The API never switches a hosted recording to the development container.

## Recording workflow

1. Confirm the patient and a second identifier. Explain that ServeQ on Render transcribes speech and uses AI to suggest speakers before review and prescription fields after review. Get permission from every adult participant. A refusal keeps the microphone off and opens manual entry.
2. Select an available language and start recording. Pause before discussing identifiers. Speak one at a time. The provisional text changes as you speak. Capture is limited to five minutes including pauses. The whole session expires after 15 minutes.
3. Choose **Stop and review**. The private Qwen model suggests Doctor or Patient from the words in each segment. It cannot recognize voices. Check the AI labels, including **Unclear / omit**, and change any incorrect roles. Split mixed speakers by line and assign the new roles. Remove identifiers. If the model is unavailable, assign speakers manually. Only the doctor can provide a diagnosis, orders, advice or follow-up. Patient statements can supply symptoms.
4. Generate a draft. Field selections and explicit statements take priority. AI returns field labels and the editor offers the original reviewed wording for acceptance. If classification fails, the editor identifies the rules-only draft. Confirm medicines, dates, supporting statements and patient identity before approval.
5. Closing, withdrawing or hiding the recording tab stops capture and discards the working copy. A doctor can start over manually. An approved prescription appears in the patient's history and in the prescribing doctor's previous prescriptions for that patient.

**Use notes** accepts one labelled entry per line. Supported headings include Symptoms, Diagnosis, Medicines, Investigations, Advice, Follow-up and Follow-up date. The browser parses notes without sending them to AI. Dates use the visit day in India. Multiple candidate dates require review. A scheduled reminder does not book an appointment.

## Production data flow

| Component | Responsibility |
| --- | --- |
| Vercel frontend | Uses the authenticated API client for readiness, consent, review and approval. Captures mono 16 kHz PCM and sends 200 ms frames over a dedicated Socket.IO WebSocket to the same API origin. No browser speech recognition or workstation service. |
| Render API at `api.serveq.tech` | Rechecks authentication, clinic, subscription, visit, assigned doctor, consent version and expiry. Claims one stream per session in MongoDB. Forwards audio to the private service and returns text only to the initiating socket. Closing drops pending audio. |
| [Private Render service](python/README.md) | Transcribes speech with Vosk. Qwen receives masked segments for speaker suggestions and reviewed roles and text for field suggestions. No patient or booking metadata, browser cookies or dashboard credentials are passed along. Neither model uses a third-party inference API. |
| MongoDB | Stores references, consent and session metadata including a hashed session token. A transaction consumes the reviewed clinical session and saves one encrypted prescription per visit and doctor. The application does not persist audio, transcripts or model prompts. |

Recognition, masking, speaker labels and field suggestions can be wrong. Speech packs cover US English, Indian English and Hindi. Spoken field rules are in English. Some labelled headings are supported in Hindi and Bengali. Validate quality for the intended clinic before use.

See [production setup and verification](PRODUCTION.md).
