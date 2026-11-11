[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# Development Method

This extension is developed using the human developer and AI coding agent architecture shown in Figure 1. The architecture provides a workspace container where developers and agents can work on code. The build container is a separate fresh environment for each build. In our experience, this method can produce more complete, higher-quality, and possibly safer problem solving packages in less time than a developer working alone.

![Block diagram of the development architecture](../../images/development-architecture.png)

Figure 1: Architecture for Developing Problem Solving Packages with AI Coding Agents

A suitably qualified and experienced developer for the problem domain guides where product development effort goes, and how coding progresses with the AI agent's greater recall, search capability, high-probability code generation, test and self-check loops provided by the coding harness, and its resulting general thoroughness. The developer's skills, the AI agent, coding harness, LLM, and resources provided are clearly critical factors determining the quality of the experience and outcome.

The developer explores and defines the needed features, guides, and reviews before committing and pushing to the Git Source Control Provider (e.g. GitHub). The AI agent can be granted almost full control within the workspace container during development, for example, to install needed testing packages. A key in the workspace is available to push code to the external Git Source Control Provider. A fresh container under the control of the Git Source Control Provider is spun up to build the Problem Solving Package from the source controlled code. The offline tests run in both: in the workspace container while developing, and in that fresh container before the package is built; the live tests, which need real Fabric resources, run only in the workspace container. The built package can then be run by end-users to solve their real-world problems.

The developer regularly prompts the AI agent for information (options, best practices, standards, suggestions, summaries), reviews, and makes decisions, for example:
- Review the current repo for vulnerabilities and security issues.
- Review the current repo for structural and logic issues.
- Review the current repo, then add feature X.

In cases that warrant it, a third-party reviewer and tester may also be used.
