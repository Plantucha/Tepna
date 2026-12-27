---
bump: patch
type: fixed
---
The Muse recorder writes the raw frame before it decodes the frame.

- **Before:** an error in the decoder lost the raw frame. The stall check read the same frame as new data, so nothing showed the loss.
- **Now:** the raw frame is in the file in each case. The frame counts as refused, with the kind of the error, on the card of the device.
- **The journal** gets one line for each kind of error in a session.
