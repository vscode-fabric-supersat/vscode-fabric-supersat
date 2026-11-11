[Fabric Supersat](../../README.md) › User Guide

# Running Notebooks with Fabric Data Engineering

Microsoft's [Fabric Data Engineering](https://marketplace.visualstudio.com/items?itemName=SynapseVSCode.synapse) extension (`SynapseVSCode.synapse`) has a kernel that runs notebooks on Fabric, but only for notebooks in its own **work folder**. `Fabric Supersat: Use Fabric Data Engineering` (desktop only) connects the two, after asking:

1. It copies each notebook in this project that is also in the selected workspace into `.fabric-supersat/fabric-de/`, laid out the way Fabric Data Engineering expects, outputs included. Notebooks not in the workspace yet get their copy when you upload them.
2. It points Fabric Data Engineering's `synapse.localWorkFolderPath` setting at that folder. **This setting applies to every project on the computer.** `Fabric Supersat: Stop Using Fabric Data Engineering` puts the previous value back, and keeps the copies.

Then open a copy, select a kernel from the Fabric collection (PySpark or Python), and run it. You need `ipykernel` in the Python environment Fabric Data Engineering uses, and:

- **Sign in to Fabric Data Engineering** (with its own sign-in) before running a cell. Without it, the kernel just keeps spinning.
- **Don't select a workspace in Fabric Data Engineering.** It isn't needed, and avoids its notifications.
- **Use only its kernel.** Download, upload, compare and so on with Fabric Supersat: some of Fabric Data Engineering's own actions break the link with your `.py` (below).
- **Run the copy**, not the notebook's `.fabric-supersat/Notebooks` `.ipynb` (see [When the Kernel Keeps Spinning](#when-the-kernel-keeps-spinning)). Running the notebook's `.py` runs its copy.

**While it's on, the copies are the notebooks' `.ipynb` files**, wherever Fabric Supersat uses a notebook's `.ipynb`, for the selected workspace. The `.py` is still the source of truth: saving a copy updates its `.py` and the other way round, downloading writes into the copy, and the toolbar buttons work on it. Copies follow notebooks that are uploaded, downloaded or deleted; on stopping, their outputs go back to `.fabric-supersat/Notebooks`.

In Fabric Data Engineering's own tree, a copy shows as **modified** when its `.py` has changed since it was last downloaded or uploaded, as for [Upload Changed](notebooks.md#upload-changed). These Fabric Data Engineering actions don't work on copies, by design:

- **Publishing**: upload with Fabric Supersat instead.
- **Setting the default lakehouse or switching the environment**: change them with [Fabric Supersat's commands](notebooks.md#lakehouses-and-environments) and upload.
- **Updating a copy from Fabric** ("update from remote"): download with Fabric Supersat instead. Fabric Data Engineering's would leave the `.py` no longer in Fabric's Git format.

Fabric Data Engineering has no public API for this. The copies follow its work folder's layout as of versions 1.28.0 and 1.28.1, and a later version may change it; if its work folder reports a different layout version, the command stops rather than write files it would misread.

`Fabric Supersat: Log Fabric Data Engineering Structure` helps when a new version changes the layout: set its work folder, download a notebook with Fabric Data Engineering itself, then run the command. It writes the work folder's files and JSON contents to `.fabric-supersat/diagnostics/fde-structure-<date and time>.txt`, with IDs, names, emails and text replaced by placeholders, and cell code and outputs left out, so it can be shared. Check it before sharing anyway.

## When the Kernel Keeps Spinning

Fabric Data Engineering's kernel gives no error when it can't run a notebook: the cell just keeps spinning. When it's selected on a file it can't run, Fabric Supersat shows a **warning button** (an amber triangle) in the notebook toolbar, just after **Run All**. Click it for what's wrong and buttons for the fixes, such as opening the copy or selecting another kernel. `Fabric Supersat: Clear and Run All` explains instead of running.

This happens on a notebook's `.fabric-supersat/Notebooks` `.ipynb` (open its copy instead), or on a copy while Fabric Data Engineering's work folder isn't this project's (run `Fabric Supersat: Use Fabric Data Engineering` again).

If a copy's run keeps spinning with no warning, check that you're signed in to Fabric Data Engineering, and that the notebook is in the selected workspace.
