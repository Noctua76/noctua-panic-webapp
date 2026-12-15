# Guard capture and supervisor voice

Review only; coordinated Backend lifecycle candidate required. Demo-only policy activation needs independent acceptance/Owner approval.

Microphone remains unchecked. Camera starts only after the Guard clicks Live/Record; a separate microphone request happens only after explicit opt-in. Denial continues video-only with a warning. Audio/video remains encrypted on-device and bound to the authenticated company, Guard, site and session. The existing single-capture form and encrypted recovery flow remain unchanged. Reconnects reuse the same capture/report binding. The Backend additionally supports explicit multi-capture associations and per-video metadata for compatible clients.

Supervisor voice plays on a separate element and server state supplies the speaking administrator name. One authorized administrator gets a renewable floor. Administrator cannot activate Guard microphone or camera remotely. NYRA mute is unrelated to voice playback.

For live captures with voice enabled, MediaRecorder records one synchronized audio track alongside the original camera track. A single Web Audio destination mixes the Guard microphone, when the Guard opted in, and the authorized supervisor's decoded remote microphone. The Guard microphone stays active during overlapping speech. Only the separate audio element plays the remote track, and the mixer does not render to the speakers or feed either source back into LiveKit. Browser echo cancellation applies to the physical microphones. Both sides see recording notices.

Supervisor audio remains recordable when the Guard microphone is off or denied. The shared audio track can contain silence before a supervisor speaks. On voice departure or reconnect only the relevant remote source is detached. Queue encryption, report binding and device cleanup still use the existing paths. A browser without an active audio mixer can still capture and stream video, with supervisor talk unavailable. If an active mixer stops, the capture stops with a visible interruption instead of silently dropping the conversation. Physical phone and speakerphone echo checks remain pending at ALD.
