# YunLeFun To-Do for Craft Hub

In Craft Hub desktop, open **Overview → YunLeFun To-Do → Connect account**. Sign in with the email or mainland China mobile number linked to your YunLeFun account. Enter the verification code and complete the image challenge if prompted. The account must have access to the production To-Do service.

The overview and Today’s focus display unfinished tasks. The To-Do view includes personal lists and the inbox. Use the source’s refresh button to pull changes made on other devices. Quick capture saves into the selected list, including the inbox. The completion circle updates the cloud task, and **Undo** restores its previous status.

Tasks already imported from Microsoft To Do appear when you sign in to the destination YunLeFun account. For pending exports and imports, use the separate [migration tools](https://github.com/YunLeFun/api).

The desktop stores the renewable login grant in the operating system credential vault under this Craft Hub profile. The sync cursor and records live in memory for the active account. Quick capture keeps its draft and stable request ID locally so the same draft can be retried after a lost response. Reminders sync as task fields. Disconnect from the To-Do view to remove the local grant and clear the active snapshot.

Shared project lists appear under **Shared ·** in the source browser. Filter by list, tag and assignee together. Only personal tasks and shared tasks assigned to the signed-in account enter Today’s focus. On macOS, rename shared tasks, complete or reopen them, and delete them when the server allows it. Manage membership and assignment in YunLeFun To-Do. Quick capture only offers personal destinations.

Open task details on macOS and choose **Link Project and Prepare Agent Handoff**. The existing handoff dialog saves a machine-local list default or a single task override. Review the project and context before choosing a tool. Linking a project does not grant trust, launch an agent or update the cloud task.

Refresh checks the current membership and revision before reusing an in-memory snapshot. Unavailable shared lists are omitted and coverage is marked partial.

## Agent sessions

Use **Link Agent Session** in native task details or select an existing session in the handoff dialog. A successful Paseo dispatch with a session ID also links the task. Opening an app or working on the same branch does not identify a conversation. Each task has one current link, scoped to the source installation, account, list, kind and item. Unlinking keeps the original conversation and handoff history.

The task list refreshes session progress every 15 seconds while active. Click a Codex or Paseo status to return to that conversation. A completed turn does not complete the cloud task. When a session leaves the live discovery window its state becomes unknown, and the saved session ID remains available for reopening.
