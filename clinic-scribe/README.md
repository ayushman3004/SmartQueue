# ServeQ medical scribe

A doctor opens **Doctor dashboard → Open scribe** on a linked visit. The browser transcribes the conversation and prepares a prescription draft locally. Only the doctor can issue it. Appointments, queue check-ins and walk-ins use their existing booking and patient records.

## How to use it

1. Start the assigned visit. Confirm the patient and a second identifier before turning on the microphone. Check **Previous prescriptions** if the patient has seen you at this clinic before.
2. Select **Record consultation** at an enrolled clinic. Choose a speech language and set up the local speech pack if prompted. Explain the workflow and obtain permission from all adult participants. A refusal leaves the microphone off and opens manual entry.
3. Start recording. Pause before discussing names or other identifying details. Keep the tab visible. Capture stops after five minutes including pauses. The session expires after 15 minutes. Closing, withdrawing or hiding the recording workspace discards the unsaved transcript and draft.
4. Stop and review. Assign each segment to the doctor or patient. Omit irrelevant, mixed or unclear speech. Correct recognition errors and remove identifiers. Recognition does not identify speakers. A doctor can put separate instructions on new lines or choose a field for wording the automatic rules may miss.
5. Generate the draft. Check the source for each field. Correct omissions or errors, preview the final prescription and explicitly confirm medications, the date and the patient before approval.
6. Patients can view and download the result in **Profile → Saved prescriptions** or **Visit history**. The same prescribing doctor can view the record during a later visit for that patient at the same clinic. Prior prescriptions are read-only and never populate the new draft.

**Use notes** accepts one labelled entry per line, including Symptoms, Diagnosis, Medicines, Investigations, Advice, Follow-up and Follow-up date. Notes and manual entry also work on completed visits. The admin example uses synthetic data with no microphone.

## What the scribe extracts

The browser uses on-device speech recognition and local field rules. Explicit cues such as “My diagnosis is …”, “I prescribe …” and “Follow up in two weeks” are supported. Only doctor statements can supply orders. The scribe preserves instructions and units as stated. It does not choose a medicine, invent a dose, diagnose or fill missing clinical details.

The date picker accepts a future ISO date, an unambiguous English date with a year, tomorrow, or a stated number of days or weeks. Relative dates use the visit day in India. Multiple candidate dates require manual review. Dates schedule the existing reminder and do not book a visit.

Speech recognition, identifier masking and extraction can miss information or misinterpret a statement. Review all fields before approval. Local speech languages depend on the browser and device. Spoken field cues are in English. Some labelled headings are also supported in Hindi and Bengali. This workflow has not been clinically validated.

## Data flow

| Boundary | Data |
| --- | --- |
| Doctor's browser | Local speech recognition processes the microphone stream. The app creates no audio file. Transcript, unapproved fields and source references stay in memory. A speech pack download can occur before recording. |
| Existing Express doctor API | Validates session, clinic, assignment, patient, consent and the review decision. Receives the final approved prescription. The recording endpoints reject audio uploads and transcript classification requests. No scribe API key or external LLM is involved. |
| MongoDB | The consent session stores visit references, timing, language, state and a hash of the random session token. A transaction approves that session and inserts one prescription per doctor and booking. Clinical fields are encrypted with the existing prescription key. Database references and scheduling metadata remain queryable. |
| Patient and doctor | The patient's private Socket.IO room receives a refresh event without clinical content. Authenticated record and PDF requests enforce account scope. Assisted prescriptions use link-only email. Optional notifications follow existing settings. |

[Enable and verify recording](PRODUCTION.md) · [Capture](../src/components/scribe/localSpeech.js) · [Draft rules](../src/components/scribe/draft.js) · [Consent and approval](../src/modules/doctor/consultation.js)
