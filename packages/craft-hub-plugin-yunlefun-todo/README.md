# YunLeFun To-Do for Craft Hub

In Craft Hub desktop, open **Overview → YunLeFun To-Do → Connect account**. Sign in with the email or mainland China mobile number linked to your YunLeFun account. Enter the verification code and complete the image challenge if prompted. The account must have access to the production To-Do service.

The overview and Today’s focus display unfinished tasks. The To-Do view includes personal lists and the inbox. Use the source’s refresh button to pull changes made on other devices. Quick capture saves into the selected list, including the inbox. The completion circle updates the cloud task, and **Undo** restores its previous status.

Tasks already imported from Microsoft To Do appear when you sign in to the destination YunLeFun account. For pending exports and imports, use the separate [migration tools](https://github.com/YunLeFun/api).

The desktop stores the renewable login grant in the operating system credential vault under this Craft Hub profile. The sync cursor and records live in memory for the active account. Quick capture keeps its draft and stable request ID locally so the same draft can be retried after a lost response. Reminders sync as task fields. Disconnect from the To-Do view to remove the local grant and clear the active snapshot.

Shared project lists appear under **Shared ·** in the source browser. Filter by list, tag and assignee together. Only personal tasks and shared tasks assigned to the signed-in account enter Today’s focus. Shared tasks are read-only here. Use YunLeFun To-Do for membership, assignment and status changes. Quick capture only offers personal destinations.

Open task details on macOS and choose **Link Project and Prepare Agent Handoff**. The existing handoff dialog saves a machine-local list default or a single task override. Review the project and context before choosing a tool. Linking a project does not grant trust, launch an agent or update the cloud task.

Refresh checks the current membership and revision before reusing an in-memory snapshot. Unavailable shared lists are omitted and coverage is marked partial.
