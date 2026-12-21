---
bump: patch
type: fixed
---
PulseDex and ECGDex replace a beat 20 % from its local median only beside a sudden jump. A person with strong rhythm changes swings 20 % in smooth steps, and the old rule replaced those real beats. The jump limit comes from the quiet differences of the record itself. The apps still replace an interval out of range, and the run refusal still reads the old flags.
