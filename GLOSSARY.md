# In Stride Feedback

Attorneys report their experiences, triagers organize the evidence, and product owners decide what work to pursue.

## Language

**Esquire**  
The fictional legal chat product where attorneys work and submit feedback.

**In Stride**  
The internal feedback platform where staff triage reports and product owners decide what to send to Linear.

**Report**  
One customer submission, made in Esquire or by email, including any rating and the single comment that may follow it. A submitted comment is never replaced. Two independent submissions about the same problem remain two reports.

**Follow-up**  
A **report** received by email that cites an earlier report's reference. It is linked to the original and never changes it; a firm is counted once across both.

**Unknown sender**  
The status of an emailed **report** whose sender matches no known attorney. The report is kept for triage and attributed to no firm.

**Task**  
One piece of work Esquire delivers in a conversation, such as an evidence matrix. A correction of that work belongs to the same task.

**Feedback prompt**  
Esquire's unrequested invitation to rate a **task**. A task receives at most one, and the reason for asking is recorded before the attorney responds.

**Receipt**  
The single thank-you email for a **report**, carrying its reference and a way to follow up by email. It never repeats the attorney's feedback.  
_Avoid_: Confirmation email, notification

**Tag**  
A classification of what a **report** is about. A tag suggested by AI is a proposal until a staff member approves it.  
_Avoid_: Label (reserved for development tickets)

**Evidence version**  
A count kept on a **report** that increases whenever the attorney adds to it, such as a late comment. An AI result is kept only if it was computed from the current version.

**Work item**  
A standalone **report** or a **feedback group**. Inbox and Kanban show the same active work items. A report enters both as soon as it arrives.

**Demo persona**  
A seeded fictional attorney, triager or product owner that a demo visitor acts as. It shows what each role may do; it does not identify the visitor.

**Triage card**  
The internal view of a **report**, with its source context and staff discussion.

**Feedback group**  
Two or more **reports** about the same underlying problem. Once staff confirm a group, it appears once in Inbox and Kanban. Each original report remains accessible inside it. Staff can split a report out to stand alone. A single remaining report also stands alone. Sharing a **Linear issue** does not by itself create a group.

**Acknowledgment**

Opening a **report** marks it read for the whole staff team. Approving a grouping acknowledges every included report, even if nobody opened it individually. Staff can see who acknowledged each report. This completes triage even without a tag, vote or comment. Staff can mark the report unread again.

**Urgency flag**

An AI flag on a **report** remains visibly provisional until a staff member confirms or dismisses it. Kanban immediately shows flagged or confirmed urgent **work items** in **Urgent** while they need a decision. Items that already have a decision stay in their current lane.

**Archive**

Remove an item from Inbox and Kanban while keeping it retrievable in Archived reports. Staff can restore it. Declining work is a separate product decision.

**Escalation**  
A triager’s request for prompt review by a product owner. The owner decides the work’s priority.

**Prioritization profile**  
A set of criteria a product owner uses to compare problems, such as the number of affected firms or the revenue those firms represent.

**Internal upvote**  
A staff member’s expression of support for a **report** or a **feedback group**. Customer demand counts remain unchanged.

**Internal comment**  
A private message on a **triage card** visible to triage and product staff.

**Linear issue**  
An engineering work item that tracks delivery status and deadlines. Multiple **reports** can link to one issue, whether grouped or standalone. A report added to a linked **feedback group** inherits the issue link and keeps it if split out of the group.

**Customer proposal**  
A customer-safe description of a possible change. Publishing it is a separate decision from creating a **Linear issue**.
