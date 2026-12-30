# Refunds keep Course Progress and freeze access while pending

When a Refund Request is approved we end the learner's access but keep their Course Progress, hidden until they buy the course again. Refunds involve real money: the watch and completion record is the evidence behind each Resolution and any later dispute, it keeps counting toward the refund limits so buy–watch–refund loops don't reset, and deleting it can't be undone. Access is frozen while a Refund Request is pending, so the record the Admin judges is the record at the time of asking, and a learner can't finish the course while waiting for their money back.

## Considered Options

- **Delete Course Progress on Refund**: rejected. It destroys the evidence and resets the watch and completion limits for a later purchase.
- **Keep it for N days, then delete**: rejected. It needs a cleanup job and reopens the abuse loop after N days. Removing personal data belongs with account deletion, not refunds.
- **Keep access while pending and show "at request" vs "now" figures**: rejected. Learners could watch the whole course before an Admin acts. Freezing costs honest learners some waiting time; they can email support, and an Admin declines the request to give access back.
