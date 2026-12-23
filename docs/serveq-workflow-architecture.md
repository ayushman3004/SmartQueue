# ServeQ architecture review · Archived hosted scribe proposal

> **Historical design.** The hosted speech and text routes, diagrams, deployment steps and cost estimates below describe an earlier prototype. The current scribe runs entirely on the doctor’s device. Its API accepts consent and review events and an approved prescription. Audio and transcript uploads are disabled. Use the [current workflow](../clinic-scribe/README.md) and [production checklist](../clinic-scribe/PRODUCTION.md) for implementation and deployment.

**Architecture review · 16 December 2026 · repository baseline `58060ad` with the hosted scribe changes**

[Architecture PDF](../output/pdf/serveq-architecture.pdf) · [Diagram files](#diagram-files) · [Evidence and limitations](#repository-evidence)

This guide preserves the design reviewed before the move to local transcription. [Production instructions](../clinic-scribe/PRODUCTION.md) cover server configuration and release. **The recording workflow has not been clinically validated or deployed to production as part of this change.**

<!-- sheet Decision | 22 38 40 | B L -->
## Executive overview

[Figure B · ServeQ with a hosted scribe](diagrams/serveq-target.svg) · [Figure L · What changes for a clinic](diagrams/serveq-comparison.svg)

The doctor opens a visit-linked workspace and chooses recording, labelled notes or manual entry. Hosted processing is optional. Only a doctor at the enrolled clinic can use it on an active, assigned visit.

| Decision | Why it fits ServeQ | Evidence required before expansion |
| --- | --- | --- |
| Keep the visit as the anchor | Booking links a patient and clinic and can carry a staff assignment. Reusing it avoids a second patient directory. | Demonstrate that an unlinked queue row, shared phone or changed doctor cannot cause a wrong-patient issue. |
| Use one hosted API account | The ServeQ server routes audio through OpenRouter to ElevenLabs and reviewed text through OpenRouter to OpenAI. The browser has no model credentials. | Verify billing, both provider routes, permitted regions, retention terms and informed permission before clinical use. |
| Allow extraction only | The scribe copies explicitly stated facts into a private draft. Only the doctor decides what to prescribe and signs off on the exact text. | Compare correction time and critical errors against the manual form. No automated diagnosis, treatment, medicine selection or missing-value completion. |
| Keep manual care available | Refusal, withdrawal, outages and uncertainty must never force a recording or lower the standard of care. | Rehearse the manual workflow, including the clinic’s paper downtime procedure when ServeQ itself is unreachable. |

### Release decision

Start with a synthetic visit and a funded, capped key. Measure the audio minutes, tokens, latency and correction burden per visit. A separate clinical and privacy review determines whether to enrol a clinic.

> A useful pilot reduces the doctor’s documentation time without an increase in clinically important errors. Stop a pilot immediately for unauthorised recording, wrong-patient release or a serious unsafe output.

<!-- sheet Baseline | 20 37 43 | A -->
## The implemented platform

[Figure A · How ServeQ runs today](diagrams/serveq-runtime.svg)

The repository contains one npm package. React 19, React Router 7, Vite 8 and Tailwind 4 deliver the browser UI. Express 5, Mongoose 9 and Socket.IO 4 share a Node.js 24 process. The gateway registry describes modules inside that process.

| Surface | Entry points under /api | Responsibility today |
| --- | --- | --- |
| Identity | `/auth`, `/auth/google`, `/admin/access`, `/admin/signin` | Password and Google sign-in, WhatsApp phone codes, email OTP, recovery and session checks. Legacy `/otp/send` and `/otp/verify` return 410. |
| Clinic admission | `/business-applications`, `/admin/applications`, `/businesses`, `/admin` | Application review provisions an owner and draft clinic. Invitation, email activation, password policy, plan, setup, launch and moderation follow. |
| Visits and care | `/bookings`, `/queue`, `/doctors`, `/notifications` | Patient accounts, scheduling, queue estimates, walk-ins, roster access, assigned visits, prescriptions, PDFs and inbox. |
| Revenue | `/payments`, `/subscriptions`, `/coupons`, `/create-order`, `/verify-payment` | Cash or UPI at the counter, booking and standard checkout, Razorpay orders, verification, plan activation, coupons and invoices. |
| Operations | `/analytics`, `/reviews`, `/maps` | Clinic activity, collected sales, ratings and optional Pro insights. Google and Nominatim support location lookup. |
| Communication | `/chat`, `/chatbot`, `/support`, `/waitlist` | Booking messages, clinic discovery assistance, tickets and prelaunch registrations. |
| Callbacks | `/payments/webhook`, `/whatsapp/webhook` | Provider-specific signature checks. The POST payment callback and Meta router bypass the normal global limiter. |

### The existing AI boundary

Chat and analytics use a general OpenRouter adapter. The scribe has its own provider module, fixed models and restricted routing. It uses a dedicated backend key if supplied, otherwise OPENROUTER_API_KEY. Clinical content stays out of the general chatbot, analytics and service-time prediction paths.

<!-- sheet Baseline | 21 38 41 | -->
## Three routes into a consultation

A clinic is a Business. A patient is a User with the customer role. A doctor is a User linked by doctorAccess to a Business.staff entry. Appointment services use Booking even though Mongoose also registers the Appointment name with the same schema.

| Entry or transition | Implemented write path | Architectural consequence |
| --- | --- | --- |
| Appointment | `GET /api/bookings/slots/:businessId` then `POST /api/bookings`. A transaction increments Business.bookingRevision, checks capacity and overlap, and creates a confirmed Booking. | The service checks the clinic catalogue and prices. Payment is pending at the counter. No live queue row is created by this reservation. |
| Direct live join | `POST /api/queue/:businessId/join` attempts a Booking and then saves Queue.users separately. Selected write conflicts trigger cleanup and retry. | Queue has a unique businessId. An embedded row can have a null bookingId. It can start serving immediately. Never infer a visit from position or name. |
| Walk-in | `POST /api/queue/:businessId/walk-in` matches or provisions the patient, selects an available doctor and writes a waiting Booking and row together in a transaction. | A synthetic walk-in email cannot receive mail. A reserved phone is distinct from subsequent OTP proof. A name mismatch or ambiguous account needs resolution. |
| Doctor actions | `GET /api/doctors/dashboard` and `POST /api/doctors/{queue/:patientId or bookings/:bookingId}/:action` scope actions by assignment and plan. | Start, extend, advance a service, collect, call next or complete as applicable. QueueDS updates positions. A timer can complete overdue non-walk-ins. |
| Patient history | `GET /api/bookings/mine` and authorised prescription reads supply history and active visits. Socket events signal changes. | Service completion and collection are independent. A nonzero paidAmount alone does not prove settlement. |

### Unresolved consistency risks

The current doctor access helper accepts some legacy assignments by unique name and roster age. Exclude them from AI sessions until a verified staffId exists. Also resolve the two remaining refundToWallet calls in booking delay paths before relying on delay compensation. The function is missing from the checkout.

<!-- sheet Baseline | 23 38 39 | -->
## How the current records connect

MongoDB references link documents by ObjectId. Embedded arrays and snapshots represent a record’s state at a particular point in time. The application must check that each link is authorised and internally consistent.

| Model group | Relationship in this checkout | What the scribe can reuse |
| --- | --- | --- |
| BusinessApplication and User | An application records review actions, linkedUserId and linkedHubId. Owner access points back to the application. A User also holds authentication, contact and preference state. | Reuse the patient account and doctor identity. A WhatsApp preference or phone verification does not grant permission to record. |
| Business and staff | Business.owner refers to User. Services, settings, staff, hours and subscription details are embedded. User.doctorAccess links clinic and roster IDs with a registration identifier. | Owner invitation and revocation manage doctor access. Membership alone does not authorise a particular visit. Verify the current assigned clinician. |
| Booking and Queue | Each Booking references a Business and patient User. Its staff assignment, service, settlement and delivery details are embedded. Each clinic has at most one Queue with embedded users. | Confirm bookingId, userId, businessId and staffId. Keep clinical content out of queue rows, operational notes and payment records. |
| Prescription and Notification | Required immutable links identify booking, business, doctor and patient. Notification references a recipient and enforces uniqueness on recipient plus eventKey. | Reuse the encrypted record and reminder worker. Notification text can contain a due date and therefore needs its own protection. |
| Billing and communication | SubscriptionOrder references its owner. SubscriptionCoupon links a clinic, owner, issuer and possible redeemer. Chat binds a Booking, sender and receiver. Review binds a user and business, optionally a booking. | Keep invoices, chat, discounts and reviews separate from the clinical record. A visit Coupon may be scoped to a user or clinic. |
| Verification and outreach | Otp handles email and recovery challenges. WhatsAppDelivery tracks callback or provider IDs and expiry. SupportTicket has optional user and business links. PrelaunchCustomer stores waitlist details. | Retain these services for their existing purposes. Do not attach recordings, draft fields or consent receipts to them. |

<!-- sheet Baseline | 22 36 42 | -->
## What saving a prescription does today

Open scribe links a draft to a visit. The doctor can type, import labelled notes or record with permission. The browser shows a preview. The server checks consent for recordings and binds the final approval to a digest of the submitted content and visit.

| Stage | Implemented behaviour | Important limit |
| --- | --- | --- |
| Authorise | `POST /api/doctors/prescriptions` runs protect, role and doctorContext checks. It loads the Booking with the patient and verifies assignment, clinic and subscription. | Eligible states are serving, completed and legacy in-progress. Admin access here uses a special owned test clinic. The proposed live AI path must exclude admins. |
| Validate | The handler trims six text fields, requires diagnosis, checks lengths, and accepts an optional valid future followUpDate. Identity and roster text come from server records. | A unique index on booking and doctor returns a conflict on a second create. The index does not detect every possible patient mix-up. |
| Encrypt | A Mongoose pre-save hook seals names, registration ID and clinical fields in encryptedClinicalData using AES-256-GCM, a random 12-byte nonce and a configured 32-byte key. | Authenticated data binds format, record, booking, clinic, doctor and patient IDs. References, timestamps, reminder and delivery metadata remain outside. The reader accepts legacy plaintext. |
| Read | `GET /api/doctors/prescriptions` accepts an optional booking filter. `GET /api/doctors/prescriptions/:id/pdf` uses PDFKit and bundled Noto Sans. Responses are private and no-store. | Doctor and customer filters use their own IDs. Admin reads require being the doctor or patient on the record. Owners have no prescription reader. |
| Deliver | After approval the saved record can schedule eligible email, WhatsApp and follow-up work. Signed-in patients see their records in History and Profile. | Notes and recording sources use link-only email. The manual route can still attach a PDF for verified recipients. Test visits skip delivery. |

> Before a pilot, verify actual key custody, coverage of legacy records and exported copies. A rendered doctor name and registration number do not establish a legally sufficient signature.

<!-- sheet Baseline | 23 35 42 | -->
## Events, delivery and billing

MongoDB holds durable domain records and embedded outboxes. Redis or Valkey backs production limits, phone challenges, message quotas and BullMQ. Worker intervals below are polling cadences. They do not guarantee delivery times.

| Worker or service | Trigger and state | Effect and limitation |
| --- | --- | --- |
| Visit completion · 5 s | Queue lease and overdue Booking checks exclude walk-ins. | Advance eligible turns, close visits and signal changes. Completion must never approve a prescription. |
| Follow-up · 30 s | A future date schedules 09:00 IST on the previous day, or the next run if already due. Eligibility ends at 23:59:59 IST on the follow-up date. | Lease a due record, decrypt the date and persist Notification keyed by recipient and eventKey. Socket.IO signals the private inbox. |
| Transactional mail · 60 s | Claims outboxes on Booking, Prescription, SubscriptionOrder, SubscriptionCoupon and User. | Resend or SMTP delivers mail. Manual prescriptions may include an attachment for verified recipients. Unknown provider outcomes require reconciliation before resend. |
| Prescription notice · 15 s | A MongoDB scan sends ID and version through BullMQ when enabled. | Recheck eligible personal or walk-in consent and quota. Meta receives a generic notice. WhatsAppDelivery tracks callbacks. |
| Visit notices · 15 s | A separate worker reads Booking, Prescription and Notification outboxes directly. | Requires templates and separate consent. Appointment alerts use Basic or Pro. Queue turns and follow-ups require Pro and applicable clinic settings. |
| Clinic subscription | A stored SubscriptionOrder binds owner, amount and plan. Checkout or signed Razorpay events reach shared activation logic. | Activation dates survive callback replay. A clinic-specific SubscriptionCoupon is separate from a patient Coupon. The payment event cache is process-local. |

### Realtime access

Guests can join a public business room with anonymised patient rows. A user room belongs to the authenticated account. Booking chat admits its customer or an admin. The business admin room requires a clinic and admin role. Private grants are rechecked about every 30 seconds. Fetch fresh HTTP state on reconnect. Never broadcast clinical drafts.

<!-- sheet Baseline | 21 39 40 | I -->
## Hosting, release and operational limits

[Figure I · Hosted platform and provider routing](diagrams/serveq-cloud.svg)

The repository targets Vercel and Render. The release requires a reviewed backend, a matching web build, the approved clinic ID and a funded API account. Production host settings, regions and vendor contracts require separate verification.

| Boundary | Repository evidence | Operational implication |
| --- | --- | --- |
| Browser | Vercel builds dist with route HTML and rewrites. Axios sends credentials to the API host. Socket.IO uses WebSocket or polling. | The production client targets api.serveq.tech. Only the backend connects to the model providers. |
| Network | Express and Engine.IO use an optional Cloudflare origin credential. CORS, cookie-origin checks, JSON raw-body capture, Passport, request IDs and quotas apply on relevant paths. | Production admin routes require Cloudflare Access. An enabled edge guard excepts GET or HEAD liveness and readiness probes. Check deployment settings separately. |
| API and storage | Dockerfile.backend uses Node 24 Alpine and production dependencies. server.js sets up shared limits, connects MongoDB and starts workers before listening. | Use a transaction-capable replica set. Production requires Redis or Valkey configuration. Verify the shared limits before enabling messaging. |
| Release | GitHub Actions checks lint, tests with MongoDB and Valkey, build, audit, images and Nginx routing. The main-branch Render gate needs explicit enablement. | The deploy script checks release and readiness. Vercel Git deployment is separate. The repository cannot establish that a specific release is serving traffic. |
| Hosted scribe | The Express service checks roles, assignment, consent version and session stage before making HTTPS requests to OpenRouter. | Recording starts disabled. The backend must have one enrolled Business ID and a valid API key. The dashboard availability switch does not check credit. |

### Scaling prerequisites

The /live probe covers the process and /ready tests MongoDB connectivity and ping. Neither proves AI or all integrations are available. Before adding API replicas, coordinate Socket.IO fan-out, presence and polling affinity, review worker leases and add durable callback deduplication. Isolate inference capacity from API availability.

<!-- sheet Clinical design | 12 42 46 | D -->
## Doctor-controlled consultation

[Figure D · A consultation under doctor control](diagrams/serveq-consultation.svg)

A patient may decline or withdraw. A doctor can continue manually. An admin test clinic uses a fixed sample transcript and cannot open the microphone.

| Stage | Doctor and patient experience | System behaviour |
| --- | --- | --- |
| 01–02 | Choose Open scribe for an assigned visit. Check the patient’s name and a second identifier privately. | The server verifies Booking, clinic, staff and patient. A recording needs a stable staff ID and an active visit. |
| 03–04 | Explain who receives audio and reviewed text. Record the language and the explicit decision of all adult participants. | Notice version 2 covers external processing. Declining keeps the microphone off. A new recording requires new permission. |
| 05–06 | Start, pause, resume or stop. Keep the recording tab visible. A hidden tab closes the session. | MediaRecorder holds one clip until stop. Capture ends at five minutes. The API accepts at most 16 MiB. |
| 07–08 | Read the transcript, check speakers, correct mistakes, remove identifiers and omit unclear or unrelated turns. | The speech service supplies anonymous speaker labels. Only the doctor can assign roles. The second model receives reviewed, included turns. |
| 09–10 | Compare each selected field with the spoken evidence. Type missing facts, correct mistakes or reject the draft. | The draft builder accepts supported labels and explicit cues. It leaves uncertain values for clinician review. |
| 11–12 | Preview the exact record, confirm medication and date when present, then approve or discard. | The API verifies the digest and assignment. Issued prescriptions become available to the patient after the save. |

> Withdrawal stops capture and invalidates the session. It cannot recall material already sent to a provider. A saved prescription has a separate retention policy.

<!-- sheet Clinical design | 22 37 41 | C -->
## Hosted transcription and field selection

[Figure C · From speech to a draft](diagrams/serveq-pipeline.svg)

Both model calls originate in the doctor module on the backend. The recording and the text review are separate steps. The doctor checks the transcript between them.

| Component | Responsibility | Limits and checks |
| --- | --- | --- |
| Browser MediaRecorder | Captures one WebM, Ogg or MP4 audio clip in a secure browser context. Upload occurs only on stop. | The API checks the session header, content type, container signature and size. A signature check cannot establish audio quality. |
| [ElevenLabs Scribe v2](https://openrouter.ai/blog/announcements/elevenlabs-on-openrouter/) | OpenRouter receives a multipart upload with word timestamps and speaker separation enabled. The adapter groups words by speaker, pause and punctuation. | Speaker numbers identify turns within this clip only. Missing speaker information or malformed timestamps can prevent a draft. |
| Identifier masking | ServeQ masks common identifiers such as phone numbers and email addresses. The doctor corrects the transcript and removes remaining identifiers. | Raw speech may identify people. Pattern matching misses some names, locations, accents and contextual clues. |
| [OpenAI GPT-4.1 mini](https://openrouter.ai/openai/gpt-4.1-mini) | The reviewed text is classified using a JSON schema. Only a known label or omit is accepted per included turn. | The model has no tools, prescription write access or field for generated clinical prose. Patient statements qualify only for symptoms. |
| ServeQ draft builder | Copies eligible doctor statements from reviewed turns. Preserves evidence indexes for review. Blank fields remain editable. | Labelled notes use a deterministic parser without the two model requests. An unsupported suggestion can be left out. |
| [OpenRouter routing](https://openrouter.ai/docs/guides/routing/provider-selection) | Each request asks for zero data retention and denies data collection. Chat is restricted to OpenAI with provider fallback disabled. | A rejected route ends the assisted step. No automatic retry or alternative model is configured. Check contracts separately. |

<!-- sheet Clinical design | 24 35 41 | J -->
## How the draft maps to today’s form

[Figure J · When a draft becomes a prescription](diagrams/serveq-approval.svg)

A draft is evidence for the doctor to assess. It must never independently prescribe, infer a diagnosis, propose treatment, translate an ambiguous brand into another drug or complete a missing instruction. The extraction model gets no write credentials.

| Existing destination | Allowed evidence | Review and conversion rule |
| --- | --- | --- |
| `symptoms` | Explicit patient reports and clinician observations. | Distinguish reported symptoms, findings, negation and history. Exclude unverified third-party statements. |
| `medications` | A current instruction explicitly given by the verified doctor. | Preserve the whole instruction and its units. Never substitute, calculate or infer a missing attribute. The doctor must check every line and confirm the final medication field. |
| `diagnosis` | The verified doctor explicitly states the diagnosis. | Leave this field blank if the diagnosis is missing or uncertain. The doctor supplies the required text or declines to issue. |
| `investigations` | A test the doctor explicitly orders. | Separate prior results, tentative discussion and new orders. Omit unsupported items. |
| `advice` | Doctor-stated instructions only. | Do not append generic warnings or recommendations. Preserve negatives and conditions. |
| `followUp` | Stated return instructions and contingencies. | Keep relative wording as text until the doctor confirms a specific date. |
| `followUpDate` | Explicit, unambiguous future date confirmed by the doctor. | Format YYYY-MM-DD, validate against the clinic date and preview in IST. An absent date produces no scheduled date reminder. |

### Draft contract

The classifier returns an ordered array of labels. The browser maps eligible labels to the reviewed turns and records their indexes as temporary evidence. Missing or uncertain values stay blank. The server checks the final text limits of 10,000 characters per field and 2,000 for followUp. It cannot independently attest to the truth of a doctor’s edits.

<!-- sheet Data design | 24 38 38 | F -->
## Visit, consent and prescription records

[Figure F · Visit, session and prescription records](diagrams/serveq-entities.svg)

ServeQ stores scope and consent separately from the temporary audio and transcript. The doctor and patient reference existing User documents.

| Record | Fields and relationships | Lifecycle |
| --- | --- | --- |
| Booking | References the clinic and patient. The assignment identifies the roster entry responsible for the visit. | A linked queue row can open the same visit. Recording is unavailable after completion or without a stable assignment. |
| ConsultationSession | Links business, booking, doctor, staff and patient. Stores a hash of the random session ID, notice version, language, model IDs and decision time. | A partial unique index allows one active session per clinic and booking. Each session has an absolute 15-minute deadline. |
| Embedded events | A sequence of action and time pairs tracks decisions, progress and terminal events. Scope is inherited from the session. | Events contain no recording, transcript or generated draft. The session record remains after expiry until a retention process removes it. |
| Temporary review | Audio, speaker turns, field labels, evidence pointers and editable values exist during processing and review. | There is no transcript or draft collection. The browser releases the session when the doctor closes it or hides the tab. |
| Prescription.approval | Stores source, format version, decision time, staff ID and SHA-256 digest. A recording also links its consent session. | The booking and doctor pair is unique. The current schema has no general amendment history or digital signing certificate. |
| Prescription | Clinical fields are sealed by the save hook. Operational links, approval metadata, reminders and delivery state support access and workers. | Recording approval and insertion run in a MongoDB transaction. Existing manual and notes paths use a single document save. |

<!-- sheet Data design | 22 38 40 | -->
## Session API and approval protocol

The doctor routes are mounted under /api/doctors. Consent, audio and text are handled separately. Reads and writes use the authenticated session except for the revoke-only close operation.

| Route | Request and checks | Result and recovery |
| --- | --- | --- |
| POST /scribe/start | Confirm identity, visit scope, notice version, permission and language. The server checks the active doctor and clinic. | A granted session returns an opaque ID and expiry. A decline creates an inactive event. Duplicate active sessions return 409. |
| POST /scribe/renew | Every 15 seconds the browser submits the session ID. The server checks the current booking and staff assignment. | This is a validity check. It never extends the fixed deadline. A failed check ends the workflow. |
| POST /scribe/transcribe | Send one raw audio request with X-Scribe-Session. Claim the capture stage before calling the provider. | A successful request moves to speaker review. Replays and out-of-order steps fail. Timeout or invalid results end the session. |
| POST /scribe/extract | Send the session header, verified flag and edited turns. Remove omitted turns and mask common identifiers before the provider request. | Only recognised field labels are returned. The server checks the active scope again and moves to draft. |
| POST /scribe/close | Possession of the unguessable session ID permits closure even after sign-out. It grants no read or approval access. | Mark the session inactive and attempt cancellation. An explicit withdrawal can override a failed or closed event. |
| POST /prescriptions | Confirm the final preview and applicable medication and date checks. Recompute the digest from canonical fields and server-derived scope. | A recorded visit requires an active draft and assignment in the transaction. If a response is lost, check history before retrying. |

<!-- sheet Privacy | 22 38 40 | E G -->
## Identity isolation and access

[Figure E · Where identity and clinical data meet](diagrams/serveq-privacy.svg) · [Figure G · Who may see or approve a prescription](diagrams/serveq-access.svg)

ServeQ holds account and visit references. The speech provider receives audio. The text provider receives reviewed turns with roles. Speech, rare conditions and contextual details may still identify people after masking.

| Actor | Allowed | Denied or constrained |
| --- | --- | --- |
| Patient | Give, decline or withdraw recording permission. Read own issued prescriptions and request corrections. | No draft, companion audio or another account’s records. A phone match alone cannot establish the correct patient. |
| Treating doctor | Operate the microphone on a current assigned visit, verify speakers, edit the draft and approve. | Each recording step requires the current doctor, active roster link, subscription, clinic and booking. There is no general amendment endpoint. |
| Owner and reception | Existing owners manage clinic setup, roster and check-in. Proposed reception permission grants only needed operational fields. | No recording, transcript, clinical draft, approval or prescription browsing. There is no separate receptionist role in the current User enum. |
| Administrator and support | Manage admission, suspension and operational incidents using content-free evidence. Use synthetic test clinics. | Do not carry the existing admin test exception into live scribing. No routine clinical override, impersonation or content export. |
| Hosted providers | OpenRouter relays requests to ElevenLabs and OpenAI. Audio and reviewed turns have separate purposes. | No patient directory, booking identifiers, application cookies, database access or prescription authority are supplied to the models. |
| Delivery worker | Use committed fields needed for the notification and recheck eligibility. | No draft access. Assisted and notes records use account links. Verified accounts can receive attachments for manually entered prescriptions. |

### Session enforcement

ServeQ uses credentialed API requests. The opaque session ID is held in memory and stored as a hash in MongoDB. Do not log the X-Scribe-Session header, request bodies, raw audio, bearer tokens or transcript fragments. Check cross-origin permissions and account revocation before release.

<!-- sheet Privacy | 21 41 38 | K -->
## Protection, expiry and deletion

[Figure K · What is deleted and what remains](diagrams/serveq-retention.svg)

Session expiry blocks new processing and approval. Expiry alone does not erase a record or prove that an external provider has deleted its copy.

| Data | Implemented boundary | Action before clinical release |
| --- | --- | --- |
| Recording and transcript | Temporary processing in the browser, ServeQ API and relevant providers. The server clears its raw request buffer on completion. | Audit infrastructure buffers, crash reports, reverse proxies and third-party logging. Memory cleanup cannot guarantee forensic erasure. |
| Hosted requests | Request [zero data retention](https://openrouter.ai/docs/guides/features/zdr) and deny collection. Send a generic audio filename and reviewed, masked turns only to the appropriate endpoint. | Verify processor terms, data location, exceptions, access and retention. Do not record if the clinic cannot approve this transfer. |
| Session metadata | A 15-minute validity limit constrains access. The record contains decision, scope, model names and stage events. | Set a documented schedule for event deletion, retention holds and backup restoration. There is no automatic purge in the session model. |
| Approved prescription | Clinical fields use AES-256-GCM with authenticated visit and account references. Approval metadata is stored separately from the encrypted field payload. | Protect the encryption key and verify recovery. Restrict exports. Develop a reviewed process for amendments and key rotation. |
| Withdrawal and incidents | The initiating browser stops recording and cancels pending requests. Durable state blocks a late result after closure. | Cancellation is best effort across instances. Rehearse incident escalation, manual continuity and provider follow-up. A prior upload cannot be recalled. |

<!-- sheet Privacy | 23 38 39 | -->
## Indian data protection review

**Review date · 16 December 2026.** This is a design assessment for Indian clinics. Applicability, commencement, exceptions and contracts need professional review. No compliance or certification finding is made. Source titles link to the underlying instruments.

| Instrument | Relevance at the review date | Gap and required decision |
| --- | --- | --- |
| [IT Act SPDI Rules, 2011](https://meity.gov.in/sites/upload_files/dit/files/GSR313E_10511%281%29.pdf) | Health information and medical records are sensitive categories. Assess section 43A and these rules for covered bodies during the transition, including consent, notice, security, disclosure and transfer. | Inventory subprocessors, email exports, cloud locations and access. Confirm applicable written or electronic consent format, withdrawal, grievance contact, transfer conditions and security review. |
| [DPDP Act, 2023](https://www.meity.gov.in/static/uploads/2024/02/Digital-Personal-Data-Protection-Act-2023.pdf) and [G.S.R. 843(E)](https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf) | The November 2025 notification phases commencement. Initial institutional provisions and the one-year tranche have commenced on that schedule. Most processing duties and section 44(2) are in the 18-month tranche, expected May 2027. | Determine who decides purposes for each flow. A clinic may be the Data Fiduciary and ServeQ its Processor, with separate ServeQ purposes assessed independently. Contract for no training, deletion, audits, breaches and subprocessors. |
| [DPDP Rules, 2025](https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf) | Rule 1 phases commencement. Rules 3 and 5–16 are in the 18-month group. Plan clear notices, rights handling, security, verifiable authority for minors where applicable and breach notification. | Resolve Rules 6 and 8(3), including the one-year provisions for relevant data and logs and Seventh Schedule purposes. Obtain written advice about ephemeral inputs. Avoid blanket short deletion or blanket recording retention. |
| [CERT-In directions](https://cert-in.org.in/PDF/CERT-In_Directions_70B_28.04.2022.pdf) | For covered entities, assess specified incident reporting within six hours of notice, clock synchronisation and rolling 180-day ICT logs maintained in India. | Assign a contact and rehearse reports. Separately prepare Rule 7 notifications without delay and the detailed Board update within 72 hours when applicable, subject to permitted extension. |

> Recheck subsequent notices and amendments before each launch. Keep a manual-only route for minors, uncertain authority or a participant who cannot consent until a legally reviewed alternative is available.

<!-- sheet Privacy | 23 38 39 | -->
## Prescribing and medical software review

A clinician’s approval is a product safety control. Legal validity of an electronic prescription, clinician registration and the regulatory status of software each require separate evidence.

| Area | Why it matters | Release requirement |
| --- | --- | --- |
| [NMC ethics code](https://nmc.org.in/page/rules-regulations-rules-regulations-of-erstwhile-mci-code-of-medical-ethics-regulations-2002) and [2023 abeyance notice](https://www.nmc.org.in/wp-content/uploads/2026/02/NationalMedicalCommissionRegisteredMedicalPractionerProfessionalonduct.pdf) | Check current professional rules for confidentiality, registration numbers, legible prescribing and access to records. The three-year example in regulation 1.3.1 concerns indoor patients. | Verify registration against an authoritative register. A roster field is insufficient. Confirm state and facility rules for outpatient records and response deadlines. Do not import the inpatient period into audio policy. |
| [Drugs Rules, 1945](https://cdsco.gov.in/opencms/resources/UploadCDSCOWeb/2022/drug_rules/Drugs%20Rules1945n.pdf) | Review Rule 65(10), later amendments and applicable schedules for prescription particulars, date, signature, patient details and dispensing restrictions. | Counsel and a prescribing lead must review the actual PDF, required details, signing method and restricted medicines. Block unsupported scenarios. A click and a content digest alone may be insufficient. |
| [Telemedicine Practice Guidelines](https://www.mohfw.gov.in/pdf/Telemedicine.pdf) | If remote consultations are introduced, platform obligations, identity, consent, records, consultation mode and medicine restrictions apply to that use. AI must not counsel or prescribe to patients. | Start with in-person encounters. Separate teleconsultation consent from recording. Require the registered practitioner to deliver advice and issue the prescription. |
| [CDSCO software guidance, July 2026](https://www.cdsco.gov.in/opencms/export/sites/CDSCO_WEB/Pdf-documents/Guidance-document-on-Medical-Device-Software-under-MDR-2017.pdf) | Under the Medical Devices Rules, 2017, intended purpose and medical function matter. A transcription feature and extraction that affects clinical decisions need separate qualification. | Document claims, foreseeable misuse and harm. Obtain a classification opinion before pilot. If regulated, address licensing, quality processes, clinical evidence, cybersecurity, change control and post-market duties. |

### Partner readiness

For future ABDM exchange, assess consent-based interoperability and professional and facility registry requirements with the partner. No ABHA integration is assumed. Reconcile existing privacy notices, WhatsApp preferences and actual PDF delivery with the approved workflow before inviting patients.

<!-- sheet Deployment | 21 38 41 | H -->
## Where processing happens

[Figure H · API credentials and traffic](diagrams/serveq-clinic.svg)

The browser handles capture, correction and review. ServeQ authenticates the doctor, checks the visit and routes two bounded API calls. The model credential remains on the backend.

| Boundary | What crosses it | Control |
| --- | --- | --- |
| Vercel to browser | Static app assets and the public API origin. A signed-in doctor selects a visit using the ServeQ API. | Never expose a provider key as a frontend variable. Use HTTPS and a supported microphone. |
| Browser to Render | The start request binds the visit. Later requests carry the opaque session ID, audio or verified turns. The final request carries approved fields and a digest. | Use the allowlisted origin and authenticated cookie. Enforce rate limits, maximum sizes and session stage. Keep bodies and sensitive headers out of logs. |
| Render to OpenRouter | ServeQ attaches the API credential and sends a model-specific request. The speech call includes a generic file and the text call includes roles and masked content. | Each provider call has a deadline of at most 75 seconds. The scribe never uses chatbot settings or automatic key rotation. |
| OpenRouter to ElevenLabs | Scribe v2 transcribes the clip and reports word timestamps and anonymous speakers. | Check route availability, pricing, retention and data handling before activation. The doctor corrects words and roles before the text request. |
| OpenRouter to OpenAI | GPT-4.1 mini assigns a permitted label or omit to each included turn. | The API rejects malformed output. The browser accepts only eligible clinical statements. The doctor makes the final decision. |
| Render to MongoDB | Store session scope and events. Store the approved record after the final checks. | Use a replica set, protect the encryption key and verify access and recovery with a synthetic prescription. |

<!-- sheet Deployment | 23 37 40 | -->
## Estimating API costs

Use measured usage and the clinic’s contracted rates. The example below assumes 440 visits a month, with recording on half of them. It is a planning example, not a quote.

| Cost component | Quantity in the example | How to budget |
| --- | --- | --- |
| Speech | 220 clips averaging three minutes give 660 audio minutes or 11 hours per month. | Multiply 11 hours by the applicable hourly price. Check the billing unit, minimums and rounding on [OpenRouter](https://openrouter.ai/settings/credits). |
| Text input | If 220 reviewed requests average 1,500 billed input tokens including instructions, they use 330,000 tokens. | Multiply 0.33 by the [GPT-4.1 mini](https://openrouter.ai/openai/gpt-4.1-mini) input rate per million tokens. Replace the assumption with measured usage. |
| Text output | At 150 billed output tokens per request the total is 33,000 tokens. | Multiply 0.033 by the output rate per million tokens. Check the effect of longer speaker lists and omitted turns. |
| Operating costs | Add incremental application hosting, bandwidth, monitoring and support. Include clinical review time separately. | Account for applicable taxes, exchange rates and credit purchase fees. Avoid logging raw clinical content to measure costs. |
| Spend controls | Use a dedicated capped key and prepaid balance alerts. Count abandoned and failed visits separately. | A transcription can be billed even if the doctor later discards the draft. Compare total spend with the number of completed, approved visits. |

### Pilot decision

Compare the monthly cost with measured documentation time saved after speaker verification and corrections. Set an alert below the agreed budget and rehearse manual entry during a billing interruption.

<!-- sheet Deployment | 23 39 38 | -->
## Production release checklist

Use the [production runbook](../clinic-scribe/PRODUCTION.md) for exact environment variable names, deployment commands and recovery procedures.

| Step | Owner and action | Evidence before proceeding |
| --- | --- | --- |
| 1 · Account | The clinic and service owner approve both external processors, informed permission, data handling and the synthetic test plan. | Verify the account has prepaid credit, an appropriate spending limit and access to both restricted routes. |
| 2 · Backend | Set SCRIBE_OPENROUTER_API_KEY or OPENROUTER_API_KEY on Render. Set SCRIBE_CLINIC_ID to one approved Business ID in staging. | Run npm run check:scribe. It checks key configuration and account metadata. A successful result cannot prove inference or doctor eligibility. |
| 3 · Infrastructure | Deploy Dockerfile.backend with the existing MongoDB replica set, server keys, Redis or Valkey, CORS and origin settings. | Check /ready and the session indexes. Verify a 16 MiB body is allowed and that no proxy logs audio, turns or the session header. |
| 4 · Browser | Build the matching Vercel revision against the HTTPS API origin in VITE_API_URL. Restrict client variables to public values. | Confirm the browser calls ServeQ only for scribing. Test capture and review as an assigned doctor in a synthetic active visit. |
| 5 · Acceptance | Verify each provider call with fictional content. Test withdrawal, a forged assignment, expired credit, an unusable result and a duplicate save. | Require manual continuity, correct doctor and patient access, encrypted records and content-free assisted notifications. |
| 6 · Release | Approve a limited production rollout after clinical, operational and privacy review. Monitor error rate, latency and aggregate spend. | Unset SCRIBE_CLINIC_ID and redeploy every API instance to suspend recording. Preserve the prescription key when rolling back. |

<!-- sheet Clinical validation | 21 39 40 | -->
## Language and clinical validation

Language selection records the consent conversation. It does not guarantee transcription quality. Clinical performance, speaker attribution, redaction and PDF rendering must pass separately for each language, script and supported device.

| Test cohort | What can go wrong | Required evidence |
| --- | --- | --- |
| English | Indian accents, specialty abbreviations, decimals, units and similar-sounding brand names. | Compare exact stated medicine attributes and negation across clinicians, room types and microphones. |
| Hindi | Spoken numbers, Devanagari, Latin-script brands and colloquial timing phrases. | Bilingual clinicians adjudicate original text, units and intended timing. Verify glyphs and shaping in the UI and downloaded PDF. |
| Bengali | Regional pronunciation, Bengali numerals, transliterated brands and spoken dates. | Test native and Roman script separately. Validate masking of names and places, speaker changes and date ambiguity. |
| Hinglish and Banglish | Switching within a sentence, English medicine names in Hindi or Bengali and ambiguous transliteration. | Preserve source spans and mixed scripts. Measure errors near switches separately. Never use silent translation or dictionary substitution. |
| Further regional languages | Tamil, Telugu, Marathi and other cohorts may have different data, script and tooling coverage. | Admit one cohort at a time with qualified reviewers. Unsupported language or unavailable reviewers means manual entry. |

### Evaluation design

Use scripted or synthetic encounters with licensed Indian brand lists and look-alike names, background conversations, fans, masks, silence, overlap and interruptions. Keep speakers and clinics separate across development and holdout sets. Two bilingual clinicians independently annotate a reference and a third resolves disputes. Freeze model, vocabulary, configuration and device versions.

### Before live use

Measure word and character error, diarisation error, doctor-role swaps, identifier recall and overmasking, field precision and recall, exact medicine tuples, unsupported assertions, omissions, edit time and review burden. Report per-cohort denominators and confidence intervals. Use no patient data for training. A separately authorised pilot may measure prospective outcomes without retaining audio for reuse.

<!-- sheet Clinical validation | 23 37 40 | -->
## What happens when something fails

Stop assisted processing if the visit, permission or clinical evidence is uncertain. A failed request must never create a prescription.

| Scenario | Expected response | How to continue |
| --- | --- | --- |
| No recording option | Check the approved clinic ID, valid server key, active doctor role, stable assignment, browser microphone support and visit state. | Admin accounts use the demo. Completed visits and clinics without enrolment can use notes and manual entry. |
| Decline or withdrawal | A decline keeps capture off. Withdrawal closes the session and clears the current draft. Already transmitted data cannot be recalled. | Record any unlogged decision with the clinic. Continue without recording. A new recording needs fresh consent. |
| Lost network or timeout | A failed heartbeat, disconnected upload or provider timeout interrupts the assisted path. A partial result cannot be approved. | Check the visit and provider status. Use manual entry. If ServeQ is unreachable, use the clinic’s downtime process. |
| Credit or provider denial | Upstream 402 becomes a service error with guidance to continue manually. Other provider errors return a generic message. | Review account balance, key permissions and routing controls. There is no automatic alternative model. |
| Transcript or label error | The API rejects missing speaker data, invalid formats and unknown or mismatched label counts. | Verify every turn and remove uncertain statements. A model label never supplies missing content or a treatment decision. |
| Assignment or expiry | An inactive session, changed doctor or expired deadline prevents approval. A stale digest also blocks the save. | Reopen the correct visit. Check its status and patient identity before continuing. |
| Unknown save outcome | A lost response may follow a successful write. Duplicate booking and doctor pairs are rejected. | Read prescription history before retrying. Investigate discrepancies using event metadata without disclosing clinical text. |

<!-- sheet Delivery plan | 22 37 41 | -->
## Six phases with release gates

These gates describe validation work. Implementation in the repository does not establish clinical readiness.

| Phase | Work and risk | Exit evidence |
| --- | --- | --- |
| 1 · Consent | Review the actual data flow with the clinic and providers. Agree who may consent and how to respond to withdrawal. | Approved notice, informed decision workflow, privacy assessment, processor agreements and downtime plan. |
| 2 · Capture | Use fictional two-speaker visits. Test common browsers, microphone denial, pauses, tab switches and the five-minute limit. | No upload before consent and stop. Verify session expiry, cancellation and supported audio formats. |
| 3 · Transcription | Check speaker separation, word accuracy, masking and provider behaviour under the required routing settings. | Clinician-reviewed samples across noise levels and speaker patterns. Unclear speakers can be omitted. |
| 4 · Structured draft | Stress-test explicit cues, field mapping, ambiguity, malicious transcript instructions, missing roles and invented labels. | A model cannot write the record. The doctor can inspect evidence and correct, omit or reject an item. |
| 5 · Approval and access | Test transaction rollback, stale assignments, expiry, replay, key failure, reminders and account separation. | One encrypted prescription per booking and doctor. The intended patient can read the saved result. Delivery uses the expected channel. |
| 6 · Supervised rollout | Limit the first release to the reviewed clinic and supported cohorts. Watch errors, spend, latency and clinical corrections. | Named clinical owner, incident response, stop rules and successful rollback drill before expanding access. |

<!-- sheet Delivery plan | 23 37 40 | -->
## Pilot scorecard and stop rules

These are example decision thresholds for the clinical lead to approve, not results. Pre-register the sampling plan, clinical error definitions, subgroup minima and statistical limits before opening a test set. Record the version of every model and policy.

| Decision | Measurement | Example gate or action |
| --- | --- | --- |
| Is it safe to record? | Run a scripted matrix for every consent state, patient switch, expired session, compromised client assumption, processing mode, deletion failure and revoked account. | Require zero unauthorised captures, wrong-patient disclosures or unauthorised approvals. Require a recorded disposition for every purge attempt. Any breach halts the pilot. |
| Are the drafts faithful? | Begin with 100 scripted cases per language cohort, supplemented by high-risk drug, dose, allergy, negation and role-switch cases. Score against clinician-adjudicated evidence. | Require zero unsupported critical instructions in the challenge set. Possible screening targets are at least 99% precision and 95% recall for explicitly stated medication attributes, reported separately. |
| Is uncertainty visible? | Measure false attribution, missing flags, direct identifier escapes, overmasking and retained clinical meaning by script and room. | Any unflagged critical role swap or seeded identifier escaping the redaction test blocks that build. Human review remains mandatory at any measured accuracy. |
| Does the doctor save time? | Compare matched manual and assisted visits, including correction, waiting and approval. Track median completion time, abandonment and p95 latency. | Test a 20% median time reduction with no observed rise in clinically important residual error. Set a p95 stop-to-review target of 90 seconds and retest with two rooms. |
| Can a release be stopped? | Simulate a bad model update, staff revocation, disk recovery and connectivity failure. | Demonstrate site-level disablement, manual continuity and rollback to a signed known build. Monitor aggregate incident and correction rates after release. |

### Interpret small samples carefully

Zero failures in 100 independent cases still allows an approximate 95% upper error bound near 3%. Clustered encounters weaken that estimate. The pilot cannot establish safety for rare events. Size the definitive study with a statistician and keep unsupported cohorts disabled.

<!-- sheet Traceability | 22 42 36 | -->
## Repository evidence

The workspace extends the repository baseline with the hosted scribe and approval checks. The test suite covers synthetic provider responses and isolated transactions. Live provider quality, clinical acceptability and production settings require separate verification.

| Concern | Implementation anchors | Supporting evidence |
| --- | --- | --- |
| Runtime | [package.json](../package.json), [app.js](../app.js), [server.js](../server.js), [gateway router](../src/gateway/gateway.router.js), [rate limit store](../src/gateway/rateLimitStore.js) | [App routes](../src/App.jsx), [Axios](../src/api/axios.js), [Socket.IO](../realtime/socket.js), [queue projections](../src/queue/queue.view.js) |
| Identity and roles | [User](../src/modules/auth/auth.model.js), [session verification](../src/modules/auth/session-security.js), [middleware](../middleware/auth.middleware.js), [doctor access](../src/modules/doctor/doctor-access.js) | [Admin Access](../middleware/admin-access.middleware.js), [admission](business-admission.md), [walk-in identity](../src/modules/auth/walk-in-account.service.js), [socket security](socket-security.md) |
| Clinical record | [Doctor UI](../src/pages/DoctorPage.jsx), [field names](../src/hooks/usePrescriptions.js), [routes](../src/modules/doctor/doctor.routes.js), [model](../src/modules/doctor/prescription.model.js), [encryption](../src/modules/doctor/prescription-encryption.js) | [PDF](../src/modules/doctor/prescription.pdf.js), [access tests](../tests/doctor_prescription_access.test.js), [reminders](../src/modules/doctor/follow-up-reminder.service.js) |
| Hosted scribe | [Session](../src/modules/doctor/consultation.js), [archived provider contract](../tests/fixtures/hosted-scribe.js), [workspace](../src/components/scribe/ConsultationScribe.jsx) | [Tests](../tests/consultation_scribe.test.js), [provider tests](../tests/scribe_provider.test.js), [release](../clinic-scribe/PRODUCTION.md) |
| Visit data | [Business](../src/modules/business/business.model.js), [Booking](../src/booking/booking.model.js), [Queue](../src/queue/queue.model.js), [walk-ins](../src/queue/walk-in.service.js) | [Reservations](../src/booking/booking.service.js), [queue service](../src/queue/queue.service.js), [completion](../src/booking/booking.completion.js), [walk-in tests](../tests/walk_in_check_in.test.js) |
| External data | [Transactional mail](../src/modules/transactional-email/worker.js), [WhatsApp](whatsapp-integration.md), [payment controls](payment-security.md), [analytics](../src/modules/analytics/analytics.service.js) | [Chatbot](../src/modules/chatbot/chatbot.service.js), [OpenRouter](../ai/openrouter.client.js), [privacy notice](../src/pages/PrivacyPolicyPage.jsx), [email policy](invoices-and-email.md) |
| Deployment | [CI workflow](../.github/workflows/ci-cd.yml), [Render release](../scripts/render-deploy.mjs), [Vercel](../vercel.json), [Nginx](../nginx.conf) | [Compose](../compose.yaml), [backend](../Dockerfile.backend), [frontend](../Dockerfile.frontend), [deployment guide](CI-CD.md) |

> The editable guide contains relative links to the reviewed files. External links in the report identify sources for evaluation. No live audit, benchmark, device test, legal opinion or clinical validation forms part of this documentation update.

<!-- atlas -->
## Diagram files

All twelve figures have editable Mermaid source, a scalable SVG and a high-resolution PNG. Each PDF figure is vector artwork. Green marks platform components, blue scribe processing, purple storage, orange integrations, red trust and privacy checks, and grey planned controls. Arrows identify data transfers or relationships. Dashed paths are optional, except in the sequence diagram where they indicate responses.

| Figure | View | Files |
| --- | --- | --- |
| A | How ServeQ runs today | [Mermaid](diagrams/serveq-runtime.mmd) · [SVG](diagrams/serveq-runtime.svg) · [PNG](diagrams/serveq-runtime.png) |
| B | ServeQ with a hosted scribe | [Mermaid](diagrams/serveq-target.mmd) · [SVG](diagrams/serveq-target.svg) · [PNG](diagrams/serveq-target.png) |
| C | From speech to a draft | [Mermaid](diagrams/serveq-pipeline.mmd) · [SVG](diagrams/serveq-pipeline.svg) · [PNG](diagrams/serveq-pipeline.png) |
| D | A consultation under doctor control | [Mermaid](diagrams/serveq-consultation.mmd) · [SVG](diagrams/serveq-consultation.svg) · [PNG](diagrams/serveq-consultation.png) |
| E | Where identity and clinical data meet | [Mermaid](diagrams/serveq-privacy.mmd) · [SVG](diagrams/serveq-privacy.svg) · [PNG](diagrams/serveq-privacy.png) |
| F | Visit, session and prescription records | [Mermaid](diagrams/serveq-entities.mmd) · [SVG](diagrams/serveq-entities.svg) · [PNG](diagrams/serveq-entities.png) |
| G | Who may see or approve a prescription | [Mermaid](diagrams/serveq-access.mmd) · [SVG](diagrams/serveq-access.svg) · [PNG](diagrams/serveq-access.png) |
| H | API credentials and traffic | [Mermaid](diagrams/serveq-clinic.mmd) · [SVG](diagrams/serveq-clinic.svg) · [PNG](diagrams/serveq-clinic.png) |
| I | Hosted platform and provider routing | [Mermaid](diagrams/serveq-cloud.mmd) · [SVG](diagrams/serveq-cloud.svg) · [PNG](diagrams/serveq-cloud.png) |
| J | When a draft becomes a prescription | [Mermaid](diagrams/serveq-approval.mmd) · [SVG](diagrams/serveq-approval.svg) · [PNG](diagrams/serveq-approval.png) |
| K | What is deleted and what remains | [Mermaid](diagrams/serveq-retention.mmd) · [SVG](diagrams/serveq-retention.svg) · [PNG](diagrams/serveq-retention.png) |
| L | What changes for a clinic | [Mermaid](diagrams/serveq-comparison.mmd) · [SVG](diagrams/serveq-comparison.svg) · [PNG](diagrams/serveq-comparison.png) |

### Editing and verification

Edit the .mmd files directly. Their Mermaid nodes, labels and edges are also the source for the PDF plates. The documentation-only [exporter](diagrams/generate-runtime.py) reads the layout comments for fixed-size print rendering. Preserve the row grid, title and two detail lines per node, and adjacent connections. Standard Mermaid renderers choose their own layout. Figure F uses native Mermaid erDiagram syntax. The print view labels destination counts and shows selected fields. FK means a logical reference, UK a unique key and PK the primary identifier.

Run `python3 docs/diagrams/generate-runtime.py` from the project with Python 3.10+, ReportLab and Poppler’s pdftoppm available. No application dependencies, real records, environment secrets or database are needed. After editing, parse each source with Mermaid, check arrow direction and endpoints, inspect the SVG and raster exports and render every report page. The PDF contents and outline lead to the relevant sections.

The earlier [mobile journey](diagrams/serveq-customer-workflow.svg) and [mobile system proposal](diagrams/serveq-system-architecture.svg) remain historical concepts outside this atlas. Their Capacitor client, mobile onboarding and native push paths are unimplemented. Their older assumptions about staff rights, billing and storage do not describe the current server.
