# Guard capture and supervisor voice

Review only; coordinated Backend lifecycle candidate required. Demo-only policy activation needs independent acceptance/Owner approval.

Microphone remains unchecked. Camera starts only after the Guard clicks Live/Record; a separate microphone request happens only after explicit opt-in. Denial continues video-only with a warning. Audio/video remains encrypted on-device and bound to the authenticated company, Guard, site and session. The existing single-capture form and encrypted recovery flow remain unchanged. Reconnects reuse the same capture/report binding. The Backend additionally supports explicit multi-capture associations and per-video metadata for compatible clients.

Supervisor voice plays on a separate element and server state supplies the speaking administrator name. One authorized administrator gets a renewable floor. Administrator cannot activate Guard microphone or camera remotely. NYRA mute is unrelated to voice playback.

Conversation recording is NOT enabled: remote audio never enters the recording stream; while supervisor speech is received, the original microphone track feeding MediaRecorder is silenced. An independent clone continues live Guard speech. Recorder audio resumes500ms after remote audio ends. Video continues. Stop/cancel/logout/session change/pagehide stops devices and releases playback/published clones. Authorized offline recording retains its explicit consent and encrypted custody.

New READY files expire24hours after verified upload completion; incomplete uploads retain their independent upload deadline. Existing files are protected from retrospective deletion. Actual iPhone/Safari, Android/Chrome, acoustic echo and browser playback permission require Owner validation at ALD.
