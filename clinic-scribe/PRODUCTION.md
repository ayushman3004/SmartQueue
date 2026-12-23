# Enabling the on-device scribe

Use the existing React/Vite client, Express/Socket.IO API and MongoDB replica set. No extra runtime service, model account or AI provider key is required for scribing. The general discovery chatbot and analytics are separate.

## Configure the existing API

- Keep the existing `PRESCRIPTION_ENCRYPTION_KEY` stable on all API instances. A new installation requires a 64-character hexadecimal key generated with `openssl rand -hex 32`. Replacing an existing key without migrating records will make those records unreadable.
- Set `SCRIBE_CLINIC_ID` to the approved clinic's 24-character lowercase MongoDB Business ID. Keep this unset to disable recording. The clinic needs an active subscription, a doctor with active roster access and a serving visit with a patient account and stable staff ID. Admin test clinics cannot record.
- Retain the existing session, allowed origin, HTTPS, shared rate limiting and notification settings. Verify the active session and unique prescription indexes. Keep recordings, clinical requests, response bodies and session tokens out of logs, analytics, session replay and caches.
- Run `npm run check:scribe` in the API environment to validate configuration format. It makes no network requests. It cannot check the selected clinic, database, browser or clinical accuracy.

## Stage and verify

1. Run `npm run ci:frontend`. To include the recording transaction test, set `SCRIBE_TEST_MONGO_URL` to an isolated test replica set. Tests create and drop a random test database. Never target a patient database.
2. Deploy the API and client from the same revision. The new consent notice invalidates hosted sessions. Old clients cannot upload audio or transcripts. Ask users to reload after upgrading.
3. Use HTTPS or localhost. The browser must expose [on-device recognition](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/processLocally) and confirm the [selected speech pack](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/available_static) is available locally. Allow microphone access only after consent. Unsupported browsers and languages use notes or manual entry. Do not enable cloud fallback.
4. Use synthetic patients and two consenting testers. Verify permission, refusal, pause, resume, withdrawal, tab hiding, denied microphone access, expiry, reassignment and failed connections. The API should see only visit and consent metadata, session checks, review confirmation and the approved record. Check that no audio or transcript is transmitted.
5. Review the generated prescription against the synthetic conversation, including medication units and dates. Test duplicate approval and a changed patient ID. Confirm the intended patient can open and download the record and the same doctor sees it on a new visit. Check a different account with the same name cannot see it.
6. Have the clinic validate speech quality, review procedures, permission wording, access, retention and recovery before using real encounters. Treat uncertain or missed speech as a reason to use manual documentation.

## Disable recording

Unset `SCRIBE_CLINIC_ID` on every API instance and restart. Verify that the next session check closes any active recording and new starts fail. Keep the prescription key and database intact. Manual entry, previous records and appointment workflows remain available.
