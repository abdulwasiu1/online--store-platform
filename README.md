# Complete CI/CD, Infrastructure as Code, and Modern DevOps Manual — Hands-On Edition

This click-by-click and command-by-command guide takes a completed Node.js web application from a developer's laptop to development, staging, and production on AWS. It uses GitHub, Jenkins, Nexus Repository, Docker, Amazon ECR, Amazon EKS, Terraform, Ansible, Helm, PostgreSQL on Amazon RDS, and production-minded security and operations. Each lab tells you where to work, what to click or type, what success looks like, why the step matters, and what a professional team changes in production.

> **Learning boundary:** the supplied files are reference implementations containing placeholders. They do not create a finished e-commerce application and must not be applied to a real AWS account before cost, security, version, and organization reviews.

## 1. Executive summary

The developer owns application code and its tests. GitHub stores the source and branch history. A GitHub webhook wakes a Jenkins Multibranch Pipeline. Jenkins checks out the exact commit, installs locked dependencies, runs quality and security checks, builds one immutable container image, publishes evidence to Nexus, pushes the approved image to ECR, and deploys that exact digest to EKS.

Terraform creates AWS infrastructure. Ansible configures long-lived EC2 hosts such as Jenkins agents and Nexus servers. Helm describes the Kubernetes application. AWS Secrets Manager supplies runtime secrets. CloudWatch, Prometheus, and Grafana provide operational visibility.

The most important production rule is **build once, promote the same digest**. Staging and production receive an approved `sha256:` image digest; they do not rebuild source code.

## 2. Assumptions

This guide assumes:

- The application is a large functional website with HTML, CSS, browser JavaScript, a Node.js/Express API, PostgreSQL, authentication, catalogue, cart, checkout, orders, notifications, and admin functions.
- The application repository already contains `package.json`, `package-lock.json`, source code, database migrations, ESLint configuration, Jest tests, Playwright tests, `/health`, `/ready`, and `/metrics` endpoints.
- Node.js uses `npm`. Maven is only introduced if a separate Java microservice exists; it is not used to build the Node.js application.
- The lab can use one AWS account and one EKS cluster with namespaces. A real organization should prefer separate AWS accounts and normally separate production clusters.
- Jenkins and Nexus run in a tooling account or tooling VPC. Jenkins build agents are separate from the controller.
- Placeholders such as `YOUR_AWS_REGION` are replaced through reviewed configuration, never with secrets committed to Git.
- Terraform CLI 1.10 or later is used so the S3 backend can use native `use_lockfile` locking.
- The External Secrets Operator and AWS Load Balancer Controller are installed in EKS before the Helm chart is deployed.

## 3. Complete architecture diagram

```mermaid
flowchart LR
    subgraph client ["People and Clients"]
        developer[Developer]
        users[Web Users]
    end
    subgraph gateway ["Source and Traffic Entry"]
        github[GitHub]
        alb[AWS Application Load Balancer]
    end
    subgraph service ["Delivery and Runtime Services"]
        jenkins[Jenkins Pipeline]
        iac[Terraform and Ansible]
        app[EKS Online Store]
        observability[Prometheus and Grafana]
    end
    subgraph datastore ["Artifacts and Data"]
        nexus[Nexus Repository]
        ecr[Amazon ECR]
        state[Terraform State in S3]
        rds[Amazon RDS PostgreSQL]
    end
    subgraph external ["AWS Managed Integrations"]
        secrets[AWS Secrets Manager]
        cloudwatch[Amazon CloudWatch]
    end

    developer -->|"Push and Pull Request"| github
    github -->|"Webhook and Checkout"| jenkins
    jenkins -->|"Publish Packages"| nexus
    jenkins -->|"Push Image"| ecr
    jenkins -->|"Run Automation"| iac
    iac -->|"Read and Lock State"| state
    iac -->|"Provision Platform"| app
    iac -.->|"Secrets: Create Policies"| secrets
    jenkins -->|"Deploy Digest"| app
    users -->|"HTTPS"| alb
    alb -->|"Route Requests"| app
    app -->|"Read and Write"| rds
    app -->|"Export Metrics"| observability
    app -.->|"Secrets: Read Runtime Values"| secrets
    app -.->|"CloudWatch: Send Logs"| cloudwatch
    observability -.->|"CloudWatch: Send Alerts"| cloudwatch
```

The solid path is normal delivery or application traffic. Dotted paths are integrations with managed external services.

## 4. Tools and prerequisites

### Workstation

Install Git, Docker Desktop, Node.js LTS, AWS CLI v2, Terraform, kubectl, Helm, a code editor, and PowerShell 7. Ansible should run from Linux, a Linux Jenkins agent, or Windows Subsystem for Linux; it is not normally controlled from native Windows PowerShell.

Verify from PowerShell:

```powershell
git --version
docker version
node --version
npm --version
aws --version
terraform version
kubectl version --client
helm version
```

`Get-Command terraform` shows which executable PowerShell will run. `Test-NetConnection YOUR_JENKINS_HOST -Port 443` checks DNS, routing, and TCP reachability. `aws sts get-caller-identity` shows the current AWS principal and is safer than assuming the active profile.

On a developer workstation, prefer `aws configure sso` so AWS CLI profiles obtain temporary credentials through IAM Identity Center. The older `aws configure` command can save long-lived access keys in a local profile. Never run either command on a Jenkins agent: Jenkins should receive temporary credentials from an EC2 instance profile, web identity, or an assumed IAM role.

### AWS and DNS

Prepare:

- an AWS organization or lab account;
- a registered domain and Route 53 hosted zone;
- an ACM TLS certificate;
- an S3 bucket bootstrap plan for Terraform state;
- IAM roles for administrators, Jenkins infrastructure planning, Jenkins deployment, and EKS workloads;
- budget alerts before creating NAT gateways, EKS, load balancers, and RDS.

### Jenkins controller and agents

The controller schedules work, stores job configuration, and serves the UI. Agents execute builds. Never make the production controller a general-purpose Docker build machine. A compromised build must not automatically become a compromised controller.

## 5. Professional Git workflow

Use:

```text
feature/* -> develop -> staging -> main
```

1. Create `feature/order-history` from `develop`.
2. Commit small, reviewed changes.
3. Open a pull request to `develop`; Jenkins performs CI but does not deploy the feature branch.
4. Merge to `develop`; Jenkins builds once, publishes evidence, pushes to ECR, records the digest, and deploys development.
5. Promote by opening a pull request from `develop` to `staging` with the approved digest in release metadata.
6. Approve the Jenkins staging gate; deploy the existing digest and run acceptance tests.
7. Open a pull request from `staging` to `main`.
8. Create a signed release tag, approve production, and deploy the existing digest.

Protect `develop`, `staging`, and `main`: require pull requests, successful Jenkins checks, resolved discussions, current branches, and at least one or two reviewers. Restrict who can dismiss reviews and push tags. Do not let developers bypass the production gate with direct pushes.

Tags name releases, for example `v1.4.0`. The container digest is the immutable identity. A tag is readable but can be moved in some registries; a digest identifies the exact bytes.

### Lab 1: create the repository and first local clone

**Where:** GitHub in the browser, then PowerShell in the project folder.

1. Sign in to GitHub and select **New repository**.
2. Enter a repository name such as `online-store-platform`.
3. Choose **Private** for company or training work that must not be public.
4. Leave **Add a README**, **Add .gitignore**, and **Choose a license** unchecked when the local folder already contains files. This avoids an unnecessary first-history conflict.
5. Select **Create repository**.
6. Copy the HTTPS repository address from the **Quick setup** panel.
7. Open PowerShell and move to the parent folder of the local project.
8. If the project is not yet a Git repository, run the following commands. Replace the URL.

```powershell
git init
git branch -M main
git remote add origin https://github.com/YOUR_ORGANIZATION/online-store-platform.git
git remote -v
```

`git init` creates the hidden `.git` history database. `git branch -M main` renames the current branch even if a branch already exists. `git remote add origin` gives the GitHub address the conventional short name `origin`. `git remote -v` verifies the fetch and push addresses without changing anything.

**Success check:** `git status` says you are on `main`, and `git remote -v` shows the expected GitHub URL twice.

**Production note:** create repositories inside a company organization, require single sign-on, assign code owners, and avoid repositories owned by one employee's personal account.

### Lab 2: create and understand `.gitignore`

1. In the repository root, create a file literally named `.gitignore`.
2. Add these safe starting rules:

```gitignore
# Local secrets and environment overrides
.env
.env.*
!.env.example

# Installed dependencies and generated results
node_modules/
coverage/
dist/
*.log

# Infrastructure working data
.terraform/
*.tfstate
*.tfstate.*
*.tfplan
backend.hcl

# IDE and operating-system noise
.vscode/
.idea/
.DS_Store
Thumbs.db
```

A line ending in `/` ignores a directory. `*.log` ignores every file ending in `.log`. `!.env.example` is an exception: it allows a safe template even though `.env.*` is ignored. Comments start with `#`. Git applies repository rules from the root downward.

3. Verify what Git sees:

```powershell
git status --short
git check-ignore -v .env
git check-ignore -v .env.example
```

`git status --short` gives a compact list. `git check-ignore -v` shows the exact ignore rule. The `.env` command should name a rule; the `.env.example` command should produce no ignored result.

4. Commit the file so every developer uses the same rules:

```powershell
git add .gitignore
git commit -m "chore(repo): add safe ignore rules"
```

`.gitignore` does not remove a file that is already tracked. If a non-secret generated file was accidentally tracked, use `git rm --cached PATH`, review the staged change, and commit. If a real secret was committed, rotate it immediately; merely deleting it from the next commit does not remove it from older history.

### Lab 3: create the long-lived branches

1. Start from an up-to-date `main`:

```powershell
git switch main
git pull --ff-only origin main
```

`--ff-only` refuses an unexpected merge commit and makes you investigate divergence.

2. Create and publish `staging`:

```powershell
git switch -c staging
git push -u origin staging
```

3. Create and publish `develop` from `staging`:

```powershell
git switch -c develop
git push -u origin develop
```

`-c` creates and selects the branch. `-u` records the upstream so later `git push` and `git pull` know which remote branch to use.

**Success check:** GitHub's branch selector lists `main`, `staging`, and `develop`.

### Lab 4: perform one feature-branch cycle

1. Update `develop`, then create a short-lived branch:

```powershell
git switch develop
git pull --ff-only
git switch -c feature/order-history
```

2. Make one logical change and run the local checks documented by the application team.
3. Inspect before staging:

```powershell
git status --short
git diff
```

4. Stage only intended paths, then inspect the staged snapshot:

```powershell
git add src test
git diff --cached --stat
git diff --cached
```

5. Commit and publish:

```powershell
git commit -m "feat(orders): add order history endpoint"
git push -u origin feature/order-history
```

6. In GitHub, select **Pull requests -> New pull request**.
7. Set **base** to `develop` and **compare** to `feature/order-history`.
8. Select **Create pull request**, explain the change, testing, risk, and rollback, then request a reviewer.
9. Wait for the Jenkins check and reviewer approval. Resolve every conversation.
10. Select **Merge pull request** using the organization's approved merge method, then **Delete branch**.
11. Return to PowerShell:

```powershell
git switch develop
git pull --ff-only
git branch -d feature/order-history
git fetch --prune
```

`git branch -d` refuses to delete unmerged work. `git fetch --prune` removes stale remote-tracking names, not live GitHub branches.

### Lab 5: protect branches with GitHub rules

**Where:** GitHub repository.

1. Select **Settings**. If it is hidden, you need repository administrator permission.
2. Under **Code and automation**, select **Branches**.
3. Choose **Add branch protection rule**. Organizations may instead use **Rules -> Rulesets**, which can apply centrally and layer multiple policies.
4. Enter `develop` as the branch name pattern.
5. Enable **Require a pull request before merging**.
6. Require at least one approval and enable **Dismiss stale pull request approvals when new commits are pushed**.
7. Enable **Require status checks to pass before merging**. After Jenkins has reported at least once, select the Jenkins CI context.
8. Enable **Require conversation resolution before merging**.
9. Enable **Do not allow bypassing the above settings** where the plan and organization policy support it.
10. Save the rule, then repeat with stricter reviewer and deployment requirements for `staging` and `main`.

**Success check:** a direct push or unapproved pull request cannot change a protected branch.

**Professional alternative:** GitHub rulesets are preferable when an organization must apply the same controls across many repositories. Branch protection is acceptable for one repository. In either model, keep administrator bypass as a logged break-glass process, not a daily shortcut.

### Lab 6: promote code without rebuilding the image

1. Open a pull request from `develop` to `staging`.
2. Attach the successful Jenkins build number, test reports, release manifest, image tag, and immutable `sha256:` digest.
3. Merge only after staging approval. Jenkins deploys the digest supplied in `RELEASE_DIGEST`; it does not run a fresh application build.
4. After staging acceptance, open `staging` to `main` and repeat the evidence check.
5. After production succeeds, create a GitHub release and a signed tag such as `v1.4.0` pointing at the released commit.

This is the professional separation between **integration** and **promotion**. Git branches hold reviewed intent; the registry digest proves exactly which container bytes moved through the environments.

## 6. Repository structure

The reference implementation is organized as follows:

```text
complete-cicd-iac-modern-devops/
├── Jenkinsfile
├── README.md
├── app/
│   ├── Dockerfile
│   ├── compose.yaml
│   └── package.json.example
├── terraform/
│   ├── bootstrap/
│   ├── modules/{network,ecr,eks,rds}/
│   └── environments/{dev,staging,production}/
├── ansible/
│   ├── inventory/
│   ├── playbooks/
│   └── roles/jenkins_agent/
├── helm/online-store/
├── nexus/
└── scripts/
```

For a larger organization, split application and platform infrastructure into separate repositories with separate ownership. Keep the Helm chart beside the application when releases must move together. Keep shared Terraform modules in a versioned infrastructure repository.

The application must include all dependencies in `package.json` and a committed `package-lock.json`. `npm ci` refuses an inconsistent lock file, which protects repeatability.

## 7. AWS architecture

### Environment isolation

Recommended production design:

| Account | Main contents | Access rule |
|---|---|---|
| Tooling | Jenkins, Nexus, scanners, artifact metadata | Can assume narrowly scoped roles in environment accounts |
| Development | Dev EKS, RDS, test data | Automatic deploy allowed |
| Staging | Staging EKS, RDS, sanitized data | Release-manager approval |
| Production | Production EKS, Multi-AZ RDS, WAF, backups | Protected approval and break-glass procedure |

### Networking

Create one VPC per environment across three Availability Zones. Public subnets contain internet-facing load balancers and NAT gateways. EKS worker nodes and RDS belong in private subnets. RDS is never publicly accessible. The lab module limits PostgreSQL to the environment VPC CIDR. Production should narrow this further with security groups for pods or another verified workload-level control.

The lab Terraform uses one NAT gateway to control cost. Production normally uses one NAT gateway per Availability Zone or VPC endpoints for ECR, S3, CloudWatch, STS, and Secrets Manager to reduce cross-zone dependence and egress cost.

### Identity

Jenkins on EC2 receives an instance profile with temporary credentials. It assumes a different role for each environment. EKS workloads use EKS Pod Identity or a tightly scoped IAM role for service accounts. Do not use long-lived AWS access keys unless a constrained lab has no alternative.

### Data and encryption

RDS manages its master password in Secrets Manager. Enable encryption, automated backups, Performance Insights, PostgreSQL logs, deletion protection, final snapshots, and Multi-AZ for production. Store uploads in S3 rather than container filesystems.

## 8. Jenkins installation and configuration

### Step 1: create the controller

Launch a supported Linux EC2 instance in a private subnet. Attach an encrypted EBS volume for Jenkins home, an instance profile for only the AWS actions the controller requires, and a security group reachable through VPN, a bastion, or an authenticated internal load balancer.

Install a supported Java runtime and Jenkins LTS using the current official Jenkins Linux instructions. Then:

```bash
sudo systemctl enable --now jenkins
sudo systemctl status jenkins
sudo cat /var/lib/jenkins/secrets/initialAdminPassword
```

`enable --now` starts Jenkins and enables it after reboot. `status` verifies the systemd service. The final command reads the one-time setup password; treat it as sensitive.

### Step 2: install plugins

Install the smallest reviewed set:

- Pipeline and Pipeline: Declarative;
- Git and GitHub Branch Source;
- Credentials Binding;
- SSH Build Agents;
- NodeJS;
- JUnit and HTML Publisher;
- Docker Pipeline;
- AnsiColor and Timestamper;
- Workspace Cleanup;
- Role-based Authorization Strategy;
- Configuration as Code;
- Pipeline Utility Steps.

Every plugin increases maintenance and attack surface. Remove unused plugins and schedule Jenkins/plugin upgrades through staging.

### Step 3: configure tools

Open **Manage Jenkins -> Tools**:

- Create NodeJS installation `nodejs-22-lts`.
- Configure JDK only for Jenkins or Java services.
- Configure Maven only if a Java service has a `pom.xml`; Node.js continues to use npm.
- Prefer pre-baked agent images for Docker, AWS CLI, Terraform, kubectl, Helm, scanners, and Ansible instead of installing them during every build.

For an optional Java microservice, create Jenkins tool names such as `jdk-21` and `maven-3.9`, then use:

```groovy
tools {
    jdk 'jdk-21'
    maven 'maven-3.9'
}

steps {
    sh 'mvn --batch-mode clean verify'
}
```

`jdk` selects the configured Java installation. `maven` places the configured Maven executable on `PATH`. `mvn --batch-mode` disables interactive prompts, `clean` removes the previous build output, and `verify` compiles, tests, packages, and runs configured verification plugins. Maven reads `pom.xml`; npm reads `package.json` and the lockfile. Do not add Maven to a Node-only service.

### Step 4: create a Linux agent

Provision EC2 in a private subnet, run the supplied Ansible role, and connect it with SSH or an ephemeral-agent mechanism. Label it `linux-docker`. Give the agent an IAM instance profile, not static keys. Set executors according to CPU and memory; container builds are resource-intensive.

### Step 5: configure a Windows agent when needed

Install Java, Git, and PowerShell 7. Register the agent and label it `windows`. Use it for Windows-specific browser or PowerShell validation, not for Linux Docker/EKS work.

Useful PowerShell operations:

```powershell
Get-Service -Name Jenkins
Get-Process -Name java
Test-NetConnection YOUR_JENKINS_HOST -Port 443
Get-Content C:\Jenkins\agent.log -Tail 100 -Wait
```

Use each command in the place where it belongs:

| Location | Typical work | Why |
|---|---|---|
| Local PowerShell | Git changes, read-only AWS identity checks, `terraform plan`, and `kubectl get` | Fast developer feedback without granting deployment rights |
| Jenkins Linux agent | npm tests, Docker builds, scanners, Terraform automation, and Helm deployment | Repeatable tools, clean workspaces, audit logs, and role-based access |
| Jenkins Windows agent | Windows packaging and PowerShell-specific tests | Keeps operating-system-specific work isolated |
| Jenkins controller | Scheduling and administration only | Reduces the impact of a compromised build |

The normal rhythm is: edit and test locally, push to GitHub, let the webhook start Jenkins, watch the Jenkins stages, fix failures locally, push again, and use pull-request approval to promote. Avoid copying build files manually between PowerShell and Jenkins; Git, Nexus, ECR, and archived evidence are the controlled hand-off points.

### Lab 7: run a safe learning controller with Docker Desktop

This local controller is for learning the user interface. The production controller design remains Linux, private networking, persistent encrypted storage, backups, TLS, and separate build agents.

1. Open Docker Desktop on Windows.
2. Confirm Docker Desktop is using **Linux containers**. Jenkins' official container is Linux-based.
3. Open PowerShell and verify the engine is ready:

```powershell
docker version
docker info --format '{{.OSType}}'
```

The second command should return `linux`.

4. Create a persistent volume and network:

```powershell
docker volume create jenkins_home
docker network create jenkins
```

The named volume preserves jobs and configuration when the container is replaced. The user-defined network lets future containers resolve each other by container name.

5. Start Jenkins LTS. Replace the example tag with the approved current LTS tested by your team:

```powershell
docker run --name jenkins-controller --detach --restart unless-stopped `
  --network jenkins `
  --publish 8080:8080 --publish 50000:50000 `
  --volume jenkins_home:/var/jenkins_home `
  jenkins/jenkins:2.516.2-lts-jdk21
```

PowerShell uses the backtick at the end of a line as a continuation character. `--detach` runs in the background. `--restart unless-stopped` starts the container after Docker restarts unless an operator deliberately stopped it. Port `8080` serves the UI; `50000` is the optional inbound-agent port. The volume maps Docker-managed storage into Jenkins home.

6. Watch startup:

```powershell
docker logs --follow jenkins-controller
```

Press `Ctrl+C` after the log says Jenkins is fully up. This stops log following, not Jenkins.

7. Retrieve the one-time password without printing it into a shared document:

```powershell
docker exec jenkins-controller cat /var/jenkins_home/secrets/initialAdminPassword
```

8. Open `http://localhost:8080`.
9. Paste the one-time password into **Administrator password**, then select **Continue**.
10. Select **Install suggested plugins** for the first learning controller.
11. On **Create First Admin User**, create a named administrator. Do not continue using the shared `admin` identity.
12. Confirm the Jenkins URL is `http://localhost:8080/` for this lab and select **Save and Finish**.

**Success check:** the Jenkins dashboard opens and **Manage Jenkins -> System Information** shows a Jenkins home under `/var/jenkins_home`.

**Production changes:** use HTTPS and a stable DNS name, external identity, restricted administration, backup/restore tests, monitoring, pinned controller and plugin versions, a tested upgrade process, and no direct Internet exposure.

### Lab 8: install the required Jenkins plugins click by click

1. From the dashboard, select **Manage Jenkins**.
2. Select **Plugins**. Older Jenkins versions may label this **Manage Plugins**.
3. Select the **Available plugins** tab.
4. Search for one plugin name at a time, select its checkbox, then continue searching:
   - `Pipeline`
   - `Pipeline: Declarative`
   - `Git`
   - `GitHub Branch Source`
   - `Credentials Binding`
   - `SSH Build Agents`
   - `NodeJS`
   - `JUnit`
   - `HTML Publisher`
   - `Docker Pipeline`
   - `Timestamper`
   - `AnsiColor`
   - `Workspace Cleanup`
   - `Pipeline Utility Steps`
   - `Configuration as Code`
   - `Role-based Authorization Strategy`
5. Select **Install**. If Jenkins offers **Install without restart**, use it only when the page says all dependencies support dynamic loading.
6. Wait until every requested plugin shows **Success**.
7. Select **Restart Jenkins when installation is complete and no jobs are running** if Jenkins recommends a restart.
8. Sign in again. Return to **Manage Jenkins -> Plugins -> Installed plugins** and search for `NodeJS`, `Docker Pipeline`, and `GitHub Branch Source` to confirm them.

**Why dependencies appear:** Jenkins plugins are modular. Selecting one plugin may install several supporting plugins. That is normal, but every installed component becomes part of the maintenance and security inventory.

**Production changes:** test upgrades on a non-production controller, review advisories, remove unused plugins, back up Jenkins home, and record plugin versions in source control. A reproducible image can install an approved `plugins.txt`; do not let production silently float to newest versions.

### Lab 9: install Node.js as a Jenkins-managed build tool

1. Select **Manage Jenkins -> Tools**.
2. Scroll to **NodeJS installations**.
3. Select **Add NodeJS**.
4. In **Name**, enter exactly `nodejs-22-lts`. The `Jenkinsfile` uses this name, so spelling and case must match.
5. Enable **Install automatically**.
6. In **Version**, choose an approved Node.js 22 LTS patch version.
7. Leave **Global npm packages to install** empty. Project tools belong in `devDependencies` so their versions travel with the repository.
8. Select **Save**.

The pipeline syntax is:

```groovy
tools {
    nodejs 'nodejs-22-lts'
}
```

`tools` asks Jenkins to locate or install a centrally named tool and put its executables on `PATH` for the agent. `nodejs` is the tool type supplied by the NodeJS plugin. The quoted value is the UI name, not an npm package.

9. Prove it with a temporary job. Select **New Item**, name it `tool-check`, select **Pipeline**, then **OK**.
10. Scroll to **Pipeline**, keep **Definition: Pipeline script**, and paste:

```groovy
pipeline {
    agent any
    tools { nodejs 'nodejs-22-lts' }
    stages {
        stage('Verify tools') {
            steps {
                sh 'node --version'
                sh 'npm --version'
            }
        }
    }
}
```

11. Select **Save -> Build Now**.
12. Select the build number -> **Console Output**. A successful run prints Node and npm versions and ends with `Finished: SUCCESS`.

**Windows-agent alternative:** replace `sh 'node --version'` with `powershell 'node --version'`. The step must match the agent operating system.

### Lab 10: add JDK and Maven only when a Java service needs them

1. Open **Manage Jenkins -> Tools**.
2. Under **JDK installations**, select **Add JDK**, name it `jdk-21`, and configure an approved installation source or preinstalled path.
3. Under **Maven installations**, select **Add Maven**, name it `maven-3.9`, enable automatic installation, and choose an approved 3.9 release.
4. Select **Save**.
5. In the Java service pipeline, declare both names in `tools` and run `mvn --batch-mode clean verify`.

Do not install Maven merely because Jenkins supports it. The online-store Node.js service is built with npm. A professional pipeline installs only the build tools justified by the repository's language and build manifest.

### Lab 11: configure controller isolation and a build agent

First prevent general builds on the controller:

1. Select **Manage Jenkins -> Nodes and Clouds**.
2. Select **Built-In Node -> Configure**.
3. Set **Number of executors** to `0`.
4. Select **Save**.

Then create a Linux agent after Ansible has installed Java, Git, Docker CLI/BuildKit access, Node support, AWS CLI, Terraform, kubectl, Helm, scanners, and a dedicated operating-system user:

1. Select **Manage Jenkins -> Nodes and Clouds -> New Node**.
2. Enter `linux-docker-01`, choose **Permanent Agent**, then select **Create**.
3. Set **Number of executors** according to tested CPU and memory. Start with `1` for a small lab agent.
4. Set **Remote root directory** to `/home/jenkins/agent`.
5. Add labels `linux-docker`.
6. Set **Usage** to **Only build jobs with label expressions matching this node**.
7. Choose the approved launch method, commonly **Launch agents via SSH** for a long-lived lab agent.
8. Enter the private DNS name, choose the `jenkins-agent-ssh` credential, verify the host key using a managed known-hosts strategy, and select **Save**.
9. Open the node page and wait for **Connected and online**.
10. Run the following agent test from a Pipeline job:

```groovy
pipeline {
    agent { label 'linux-docker' }
    stages {
        stage('Agent readiness') {
            steps {
                sh 'id'
                sh 'git --version'
                sh 'docker version'
                sh 'aws --version'
                sh 'terraform version'
                sh 'kubectl version --client'
                sh 'helm version'
            }
        }
    }
}
```

**Security warning:** membership in a host Docker group is effectively root-level control of that host. Use disposable isolated agents, rootless/container-native builds, or a remote builder when possible. Never share a privileged build agent with unrelated trust zones.

### Lab 12: create a complete single Pipeline job

Use this job to learn the configuration screen before moving to Multibranch Pipeline.

1. From the dashboard select **New Item**.
2. Enter `online-store-single-pipeline`.
3. Select **Pipeline**, then **OK**.
4. Under **General**, enter a description and enable **Discard old builds**. Keep perhaps 30 builds and 10 artifact-bearing builds for the lab.
5. Under **Build Triggers**, leave webhook triggers off until the GitHub lab.
6. Under **Pipeline**, set **Definition** to **Pipeline script from SCM**.
7. Set **SCM** to **Git**.
8. Enter the GitHub HTTPS repository URL.
9. Choose the GitHub checkout credential if the repository is private.
10. Set **Branch Specifier** to `*/develop`.
11. Set **Script Path** to `Jenkinsfile`.
12. Enable **Lightweight checkout** if the SCM/plugin combination supports it; Jenkins can read the Jenkinsfile without a full first checkout.
13. Select **Save -> Build Now**.
14. Open the build -> **Console Output**. Verify `Checkout` runs on `linux-docker`, then follow each stage.

**Failure drill:** intentionally misspell the configured NodeJS tool name, run once, read the error, then restore `nodejs-22-lts`. This teaches that UI tool names are part of the pipeline contract.

**Why move on:** a single Pipeline tracks one configured branch. A Multibranch Pipeline automatically discovers every branch and pull request containing a Jenkinsfile and exposes `BRANCH_NAME`, which the release rules need.

## 9. GitHub integration and webhook setup

1. In Jenkins, create a **Multibranch Pipeline**.
2. Select **GitHub** as the branch source.
3. Add the repository URL and GitHub App credential.
4. Set `Jenkinsfile` as the script path.
5. Discover branches and pull requests from the same repository.
6. Add a webhook in GitHub pointing to `https://YOUR_JENKINS_URL/github-webhook/`.
7. Choose JSON content and create a random webhook secret.
8. Subscribe to push and pull-request events only.
9. Verify GitHub reports HTTP 2xx and Jenkins indexes the branch.

A webhook tells Jenkins that something changed; it should not contain code or credentials. Jenkins independently fetches the exact commit using its GitHub credential.

Prefer a GitHub App over a personal access token: installation scope, shorter-lived tokens, centralized ownership, and clearer audit records are better suited to organizations.

### Lab 13: create the Multibranch Pipeline click by click

1. On the Jenkins dashboard select **New Item**.
2. Enter `online-store`.
3. Select **Multibranch Pipeline**, then **OK**.
4. Under **General**, enter a description such as `Discovers online-store branches and pull requests`.
5. Under **Branch Sources**, select **Add source -> GitHub**. If GitHub is absent, install or enable **GitHub Branch Source**.
6. For **Credentials**, choose the GitHub App credential. For a public learning repository, anonymous access can work but is rate-limited.
7. Enter the **Repository HTTPS URL**, or choose the owner and repository fields shown by your plugin version.
8. Under **Behaviors**, keep **Discover branches**. Add **Discover pull requests from origin** and choose a strategy that tests the pull request's merge result when you want to detect integration conflicts before merging.
9. Do not automatically build pull requests from untrusted forks on a credentialed agent. Forked code can attempt to read environment data or misuse network access.
10. Under **Build Configuration**, set **Mode** to `by Jenkinsfile` and **Script Path** to `Jenkinsfile`.
11. Under **Scan Multibranch Pipeline Triggers**, webhook delivery is primary. Optionally enable **Periodically if not otherwise run** once per day as recovery from a missed webhook, not as constant polling.
12. Under **Orphaned Item Strategy**, enable **Discard old items** and set a sensible retention period so deleted branches do not leave unlimited jobs.
13. Select **Save**.
14. Jenkins starts **Scan Multibranch Pipeline Log**. Open it and verify it discovers branches that contain `Jenkinsfile`.
15. Return to the `online-store` page. Each discovered branch is now a child job.

**Success check:** `develop`, `staging`, and `main` appear after they contain a Jenkinsfile. A new feature branch appears after a scan or webhook event and receives its own build history.

### Lab 14: create and verify the GitHub webhook

The Jenkins URL must be reachable from GitHub over HTTPS. `localhost` cannot receive GitHub cloud events. For a temporary learning session, use an organization-approved tunnel; for real use, publish Jenkins behind a protected load balancer or reverse proxy.

1. In the GitHub repository, select **Settings -> Webhooks -> Add webhook**.
2. Re-enter your GitHub password or complete multifactor authentication if requested.
3. In **Payload URL**, enter `https://YOUR_JENKINS_HOST/github-webhook/`. The trailing slash avoids redirect problems.
4. Set **Content type** to `application/json`.
5. In **Secret**, paste a newly generated high-entropy value from the approved secret manager. Do not reuse a login password.
6. Keep **Enable SSL verification** selected.
7. Choose **Let me select individual events**.
8. Select **Pushes** and **Pull requests**. Keep **Ping** enabled; GitHub sends it automatically when the hook is created.
9. Select **Active**, then **Add webhook**.
10. GitHub displays the webhook page. A green check means the latest delivery returned a 2xx response.

Now connect the Jenkins job trigger:

1. Open the Jenkins job -> **Configure**.
2. For a regular Pipeline job, enable **GitHub hook trigger for GITScm polling** under **Build Triggers**.
3. For a GitHub Multibranch Pipeline, the branch-source plugin normally registers and processes events from its source configuration. Keep SCM discovery configured and save.
4. Push a harmless documentation commit to a feature branch.
5. In GitHub open **Settings -> Webhooks -> the Jenkins webhook -> Recent deliveries**.
6. Open the newest delivery. Inspect **Request**, **Response**, event type, and response code. Never copy a secret from payload data into tickets.
7. In Jenkins open the Multibranch project. Confirm branch indexing or the branch build began automatically.

**Troubleshooting in order:**

1. A red GitHub delivery means networking, TLS, proxy, path, or server error. Read the response body.
2. A green delivery but no Jenkins activity usually means the repository URL, branch-source event handling, permissions, or job trigger is wrong.
3. A Jenkins build that cannot clone is a checkout-credential problem, not a webhook problem.
4. A branch not discovered may lack `Jenkinsfile` at the configured script path.
5. After correcting a failed delivery, use **Recent deliveries -> delivery -> Redeliver**. GitHub does not automatically retry every failed webhook indefinitely, so production needs monitoring and a reconciliation scan.

**Production controls:** validate the webhook secret when the integration path supports it, restrict inbound traffic using GitHub's published hook IP ranges with an automated update process, use HTTPS, rate-limit requests, log delivery IDs, make event handling idempotent, and alert on repeated failures.

## 10. Jenkins credentials setup

Open **Manage Jenkins -> Credentials -> System -> Global credentials**. Create stable IDs because the `Jenkinsfile` references IDs, not secret values.

| ID | Type | Purpose |
|---|---|---|
| `github-app` | GitHub App | Repository discovery and checkout |
| `github-webhook-secret` | Secret text | Verify webhook authenticity |
| `nexus-publisher` | Username/password | Publish packages and candidate images |
| `postgres-test-password` | Secret text | Temporary integration-test database password |
| `jenkins-agent-ssh` | SSH private key | Controller-to-agent SSH if that model is used |
| `ansible-vault-password` | Secret file/text | Decrypt approved Ansible Vault data |

AWS credentials should come from the EC2 instance profile and `sts:AssumeRole`, not the Jenkins credential store. EKS access should map the deployment role through EKS access entries and Kubernetes RBAC.

Use `withCredentials` only around the command that needs a secret. Start sensitive shell blocks with `set +x`, use `--password-stdin`, and never print environment variables. Credential masking is a last defense, not permission to echo secrets.

### Lab 15: understand credential stores, domains, scope, and IDs

- A **store** belongs to Jenkins itself or a folder/item provider.
- A **domain** can restrict where credentials are offered, such as one hostname. The default global domain is simpler for this lab.
- **Global scope** makes a credential available to jobs allowed to use the store.
- **System scope** is for Jenkins internal functions and is normally not selectable by Pipeline jobs.
- The credential **ID** is the stable name used by `Jenkinsfile`. Choose it deliberately; Jenkins documents that an automatically or manually assigned ID is not a friendly label to rename casually later.
- The **description** is for humans and should say owner, purpose, and rotation source without containing the secret.

### Lab 16: add a Nexus username and password

1. From the dashboard select **Manage Jenkins -> Credentials**.
2. Under **Stores scoped to Jenkins**, select **System**.
3. Select **Global credentials (unrestricted)**.
4. Select **Add Credentials**.
5. Set **Kind** to **Username with password**.
6. Set **Scope** to **Global**.
7. Enter the restricted Nexus service-account username in **Username**.
8. Enter its token or password in **Password**.
9. Set **ID** to exactly `nexus-publisher`.
10. Set **Description** to `Nexus publisher; owned by platform team; rotate from secret manager`.
11. Select **Create** or **OK**.

Use it narrowly:

```groovy
withCredentials([usernamePassword(
    credentialsId: 'nexus-publisher',
    usernameVariable: 'NEXUS_USER',
    passwordVariable: 'NEXUS_PASSWORD'
)]) {
    sh '''
        set +x
        echo "$NEXUS_PASSWORD" | docker login "$NEXUS_DOCKER_HOST" \
          --username "$NEXUS_USER" --password-stdin
        docker push "$NEXUS_DOCKER_HOST/$APP_NAME:$VERSION"
        docker logout "$NEXUS_DOCKER_HOST"
    '''
}
```

`withCredentials` creates temporary environment variables for its braces. `usernamePassword` selects the credential type. `credentialsId` refers to the UI ID. `set +x` asks the shell not to echo expanded commands. `--password-stdin` avoids placing a password in the command-line argument list. The logout reduces how long the agent retains registry authentication.

### Lab 17: add the integration-test database password

1. Return to **Manage Jenkins -> Credentials -> System -> Global credentials -> Add Credentials**.
2. Choose **Secret text**.
3. Paste a random test-only password. It must not be a development, staging, or production database password.
4. Set **ID** to `postgres-test-password`.
5. Set a clear description and save.

The pipeline can bind it declaratively:

```groovy
environment {
    POSTGRES_TEST_PASSWORD = credentials('postgres-test-password')
}
```

This creates an environment variable only for that stage's context. Docker Compose receives it through `${POSTGRES_TEST_PASSWORD:?Set POSTGRES_TEST_PASSWORD}`. The `:?` form fails immediately with the message when the variable is absent, which is safer than starting a database with an empty password.

### Lab 18: configure GitHub authentication professionally

For a small lab, a fine-grained personal access token can be stored as **Username with password**, where the username is the GitHub login and the token is the password. Restrict it to the one repository and minimum read/status permissions.

For an organization, prefer a GitHub App:

1. In GitHub organization settings, create or approve a GitHub App owned by the organization.
2. Grant only repository metadata/content read, pull-request read, and commit-status/check permissions required by the integration.
3. Install it only on the intended repositories.
4. In Jenkins, open **Manage Jenkins -> Credentials -> System -> Global credentials -> Add Credentials**.
5. Choose the GitHub App kind supplied by the GitHub Branch Source plugin.
6. Enter the App ID and private key, set the ID to `github-app`, and save.
7. Return to the Multibranch Pipeline -> **Configure -> Branch Sources** and select `github-app`.
8. Save and run **Scan Repository Now**.

**Success check:** repository scanning and private checkout work without a developer's personal password.

### Lab 19: test credentials without exposing them

Never prove a credential by printing it. Prove the action it authorizes:

```groovy
stage('Verify Nexus access') {
    steps {
        withCredentials([usernamePassword(
            credentialsId: 'nexus-publisher',
            usernameVariable: 'NEXUS_USER',
            passwordVariable: 'NEXUS_PASSWORD'
        )]) {
            sh '''
                set +x
                curl --fail --silent --show-error \
                  --user "$NEXUS_USER:$NEXUS_PASSWORD" \
                  "$NEXUS_URL/service/rest/v1/status" >/dev/null
            '''
        }
    }
}
```

A zero exit code proves authorized access. Redirecting to `/dev/null` avoids logging response content. In production, use a read-only status endpoint for readiness and a separate controlled publish test in a non-production repository.

### Credential mistakes to avoid

- Do not place secrets in the Jenkinsfile, GitHub URL, Dockerfile `ARG`, image layers, Terraform variable defaults, or console messages.
- Do not use one broad credential for GitHub, Nexus, AWS, and Kubernetes.
- Do not let untrusted pull-request code run with deploy or publish credentials.
- Do not rely on masking to protect transformed, encoded, archived, or deliberately exfiltrated secrets.
- Rotate credentials, record ownership and expiry, and remove unused IDs. Prefer temporary AWS role credentials over stored AWS keys.

## 11. Nexus setup

Run Nexus Repository on a dedicated host with encrypted persistent storage, backups, TLS, and restricted administration. Configure:

1. `npm-proxy` for the public npm registry.
2. `npm-hosted` for private Node packages.
3. `npm-group` combining hosted and proxy repositories.
4. `maven-releases`, `maven-snapshots`, and `maven-public` only if Java services exist.
5. `app-releases` as a raw hosted repository for packaged release evidence.
6. `docker-candidates` as a hosted Docker repository.
7. Optional Docker proxy and group repositories for controlled base-image caching.

Hosted means your organization publishes content. Proxy caches an upstream repository. Group provides one URL combining hosted and proxy members.

Create a `jenkins-publisher` role that can browse/read the group repositories and add/edit only approved hosted repositories. Do not give Jenkins Nexus administrator rights.

Configure cleanup policies for snapshots, old candidates, and unused caches. Protect released artifacts against overwrite. Back up blob stores and the Nexus database together; a blob-store copy alone is not a consistent restore.

The `.npmrc.example` file uses an environment token. Never commit a real token or a generated user `.npmrc`.

### Lab 20: start Nexus Repository with persistent storage

**Where:** Docker Desktop and PowerShell. This local deployment is a learning environment, not the production architecture.

1. Confirm Docker Desktop uses Linux containers.
2. Create persistent storage and attach Nexus to the same learning network as Jenkins:

```powershell
docker volume create nexus_data
docker run --name nexus --detach --restart unless-stopped `
  --network jenkins `
  --publish 8081:8081 --publish 8082:8082 `
  --volume nexus_data:/nexus-data `
  sonatype/nexus3:3.79.1
```

Port `8081` serves the Nexus web interface and HTTP repository endpoints. Port `8082` is reserved in this lab for a Docker hosted connector. `/nexus-data` contains configuration, database data, search indexes, and blob-store metadata, so the named volume must survive container replacement.

3. Watch startup:

```powershell
docker logs --follow nexus
```

Initial startup can take several minutes. Stop following with `Ctrl+C` only after the log indicates the service is ready.

4. Open `http://localhost:8081`.
5. Select **Sign in**. Use username `admin`.
6. Retrieve the temporary password in PowerShell:

```powershell
docker exec nexus cat /nexus-data/admin.password
```

7. Paste it, complete the setup wizard, choose a new unique administrator password, and decide whether anonymous access is appropriate. Disable anonymous access for a private training environment unless you are explicitly testing public read behavior.
8. Store the new administrator secret in an approved password manager. Do not place it in `.env`, PowerShell history, or Jenkins.

**Success check:** `http://localhost:8081/service/rest/v1/status` reports a healthy status when requested by an authorized user.

**Production changes:** use a dedicated non-root host or supported orchestrated deployment, TLS, stable DNS, enough memory and file descriptors, encrypted and monitored storage, external backup, restore drills, separated administration, SSO where supported, and a tested upgrade path. Back up the Nexus database and blob stores consistently.

### Lab 21: create npm proxy, hosted, and group repositories

Create the proxy first:

1. In Nexus select the gear icon **Administration**.
2. Select **Repository -> Repositories**.
3. Select **Create repository -> npm (proxy)**.
4. Enter `npm-proxy` as **Name**.
5. Set **Remote storage** to `https://registry.npmjs.org`.
6. Choose the default blob store for the lab, keep a reviewed cache policy, and select **Create repository**.

Create the private hosted repository:

1. Select **Create repository -> npm (hosted)**.
2. Enter `npm-hosted`.
3. Choose the blob store.
4. Set deployment policy to an organization-approved policy. For immutable releases, do not permit redeploying the same version.
5. Select **Create repository**.

Create the group last because it refers to the other two:

1. Select **Create repository -> npm (group)**.
2. Enter `npm-group`.
3. Under **Member repositories**, move `npm-hosted` and `npm-proxy` into the members list, with hosted first when internal packages should win name resolution.
4. Select **Create repository**.

Point npm at the group for downloads:

```ini
registry=http://localhost:8081/repository/npm-group/
always-auth=true
```

`registry` replaces the public download endpoint with the Nexus group. Nexus serves internal packages and proxies/caches public ones. `always-auth` tells npm to authenticate for each request when the repository requires it.

Verify from a disposable folder:

```powershell
npm config get registry
npm view express version --registry http://localhost:8081/repository/npm-group/
```

The second command should succeed, and Nexus **Browse** should eventually show cached npm content under the proxy.

### Lab 22: create a raw release-evidence repository

1. Open **Administration -> Repository -> Repositories -> Create repository**.
2. Select **raw (hosted)**.
3. Name it `app-releases`.
4. Choose the blob store and an immutable deployment policy for release evidence.
5. Select **Create repository**.

Jenkins uploads the application package, SBOM, checksums, or release manifest to a path such as:

```text
app-releases/online-store-api/1.4.2-develop.152-a1b2c3d4/online-store-api.tgz
```

The path contains application and immutable version so humans and automation can retrieve the evidence without overwriting a previous build.

### Lab 23: enable Docker authentication and create the hosted registry

First enable the authentication realm:

1. In Nexus select **Administration -> Security -> Realms**.
2. Move **Docker Bearer Token Realm** into **Active**.
3. Select **Save**.

Then create the repository:

1. Select **Repository -> Repositories -> Create repository -> docker (hosted)**.
2. Enter `docker-candidates`.
3. Choose the blob store.
4. Under the Docker connector settings, enable the HTTP connector on port `8082` for this local-only lab. Production must use HTTPS and trusted certificates.
5. Disable redeployment of released coordinates according to policy and select **Create repository**.
6. Confirm Docker Desktop allows this local HTTP registry only if the lab requires it. Prefer a trusted local certificate over an insecure-registry exception.

Test authentication and push:

```powershell
$NexusUser = 'jenkins-publisher'
docker login localhost:8082 --username $NexusUser
docker tag online-store-api:local localhost:8082/online-store-api:1.0.0-lab.1
docker push localhost:8082/online-store-api:1.0.0-lab.1
docker logout localhost:8082
```

PowerShell prompts for the password securely when `docker login` is interactive. Jenkins instead uses `--password-stdin`. The local tag adds the registry host and immutable version. `docker push` uploads content-addressed layers; Nexus stores the manifest and blobs.

7. In Nexus select **Browse -> docker-candidates** and verify the manifest/tag appears.
8. Prove retrieval by removing only the local tagged image and pulling it again. Do not remove the Nexus volume.

```powershell
docker image rm localhost:8082/online-store-api:1.0.0-lab.1
docker pull localhost:8082/online-store-api:1.0.0-lab.1
```

### Lab 24: create a least-privilege Jenkins publisher

1. Open **Administration -> Security -> Roles -> Create role -> Nexus role**.
2. Name the role `nx-online-store-publisher`.
3. Add browse/read privileges for `npm-group` and the status endpoints required by health checks.
4. Add add/edit privileges only for `npm-hosted`, `app-releases`, and `docker-candidates` as required by the pipeline.
5. Do not add `nx-admin`, repository-delete, security-management, or blob-store administration privileges.
6. Save the role.
7. Open **Security -> Users -> Create local user**.
8. Enter user ID `jenkins-publisher`, a non-personal name and email/description, and a generated password or user token.
9. Grant only `nx-online-store-publisher`, mark the user active, and save.
10. Store the credential in Jenkins as `nexus-publisher` using Lab 16.

**Success check:** the account can upload to the intended hosted repository and cannot open Nexus administration or delete unrelated repositories.

### Lab 25: configure cleanup, backup, and operational checks

1. In **Administration -> Repository -> Cleanup policies**, create separate policies for short-lived Docker candidates and proxy caches.
2. Preview the policy before associating it. Do not apply aggressive cleanup to immutable releases.
3. Associate the policy with the intended repository, then schedule the relevant maintenance task under **System -> Tasks**.
4. Monitor blob-store capacity and task failures.
5. Back up the database and blob stores using the supported Nexus procedure and storage snapshots that form a consistent recovery point.
6. Restore into an isolated test instance at least quarterly and record recovery time and evidence.
7. Before upgrades, read the supported upgrade path, back up, test in non-production, and verify repository read/publish operations after the change.

Nexus is a repository manager and supply-chain control point, not the final AWS runtime registry. This design uses Nexus for internal npm, candidate images, and evidence; ECR stores the signed image digest promoted to EKS.

## 12. Terraform implementation

### Bootstrap state once

The state bucket cannot use itself before it exists:

```powershell
Set-Location terraform/bootstrap
terraform init
terraform fmt -check
terraform validate
terraform plan -var='aws_region=YOUR_AWS_REGION' -var='state_bucket_name=YOUR_UNIQUE_BUCKET'
terraform apply
```

The bootstrap resource enables versioning, encryption, public-access blocking, and `prevent_destroy`. Production should use KMS, access logging, IAM restrictions, and recovery testing.

### Initialize one environment

```powershell
Set-Location ../environments/dev
Copy-Item backend.hcl.example backend.hcl
Copy-Item terraform.tfvars.example terraform.tfvars
terraform init -backend-config=backend.hcl
terraform fmt -check
terraform validate
terraform plan -out=tfplan
terraform show tfplan
terraform apply tfplan
```

`init` downloads providers/modules and configures the backend. `fmt -check` enforces canonical formatting. `validate` checks internal syntax and references. `plan -out` creates the exact reviewed plan. `show` renders it for review. `apply tfplan` applies that reviewed file.

### Important syntax

| Syntax | Meaning | Why it matters |
|---|---|---|
| `terraform {}` | Terraform CLI, provider, and backend requirements | Makes tool expectations explicit |
| `required_providers` | Provider source and allowed versions | Prevents accidental incompatible upgrades |
| `backend "s3"` | Remote state storage | Enables controlled shared state |
| `use_lockfile = true` | Native S3 state lock | Prevents simultaneous writers; DynamoDB locking is deprecated |
| `provider "aws"` | AWS connection configuration | Uses the active temporary IAM identity |
| `variable` | Typed input | Reuses modules safely across environments |
| `locals` | Derived values | Avoids repeating names and tags |
| `resource` | Cloud object managed directly | Terraform records it in state |
| `module` | Reusable collection of resources | Standardizes environments |
| `output` | Published result | Passes ECR URL, EKS name, or secret ARN to authorized automation |
| `sensitive = true` | Hides normal CLI display | Reduces accidental output but does not encrypt state |
| `lifecycle.prevent_destroy` | Blocks accidental deletion | Useful for state buckets and critical data |

Do not run `terraform destroy` against shared or production infrastructure from a normal application pipeline. Separate infrastructure changes from application releases. The reference pipeline requires `RUN_TERRAFORM`, creates a plan, and gates production apply.

## 13. Ansible implementation

Run from Linux or WSL:

```bash
cd ansible
ansible-inventory --graph
ansible all -m ping
ansible-playbook --check playbooks/configure-jenkins-agent.yml
ansible-playbook playbooks/configure-jenkins-agent.yml
```

`--graph` checks inventory grouping. `-m ping` verifies SSH and Python. `--check` predicts supported changes. The final command applies desired state.

YAML meaning:

- `hosts: jenkins_agents` selects the inventory group.
- `become: true` uses sudo.
- `gather_facts: true` collects operating-system details.
- `roles` applies the reusable `jenkins_agent` role.
- `ansible.builtin.apt` declares packages that must exist.
- `state: present` installs missing packages without reinstalling existing ones.
- `service` starts and enables Docker.
- `user` creates the Jenkins account and appends the Docker group.
- `get_url` downloads versioned tools.
- `unarchive` extracts Terraform and Helm.
- `changed_when: false` prevents version checks from reporting a configuration change.

This is idempotency: a second successful run should report mostly `ok`, not repeat changes. Pin checksums and validated package repositories in production. Use Ansible Vault only for encrypted data at rest and obtain its password from a secret manager; do not commit the Vault password.

Terraform creates EC2 instances, networks, and IAM roles. Ansible configures operating systems and tools. Avoid having both tools manage the same object.

## 14. Docker implementation

The Dockerfile uses two stages.

| Line or instruction | Explanation |
|---|---|
| `# syntax=docker/dockerfile:1` | Selects the modern Dockerfile frontend |
| `FROM node:22-alpine AS dependencies` | Starts a small dependency stage and names it |
| `WORKDIR /app` | Creates/selects the working directory |
| `COPY package*.json` | Copies dependency metadata first for build-cache reuse |
| `npm ci --omit=dev` | Installs exactly locked runtime dependencies |
| second `FROM` | Starts a clean runtime image without build leftovers |
| `ENV NODE_ENV=production` | Enables production behavior in Node libraries |
| `addgroup` and `adduser` | Creates an unprivileged runtime identity |
| `COPY --from=dependencies` | Copies only prepared dependencies from the first stage |
| `--chown` | Ensures the non-root user owns application files |
| `USER appuser` | Stops running the service as root |
| `EXPOSE 3000` | Documents the internal port; it does not publish a host port |
| `HEALTHCHECK` | Tests the local `/health` endpoint |
| JSON `CMD` | Starts Node directly and preserves signal handling |

Build and test:

```powershell
docker build --pull -t online-store-api:local -f app/Dockerfile .
docker run --rm -p 3000:3000 --env-file .env online-store-api:local
docker image inspect online-store-api:local
```

`.dockerignore` keeps secrets, Git history, dependencies, coverage, and unrelated IaC out of the build context. Production images use a version plus an immutable digest, never `latest`.

### Lab 26: prepare a real local Docker development stack

Create `app/compose.dev.yaml`:

```yaml
name: online-store-dev

services:
  api:
    image: node:22-alpine
    working_dir: /workspace
    command: npm run dev
    ports:
      - "3000:3000"
    environment:
      NODE_ENV: development
      DATABASE_URL: postgresql://app_user:${POSTGRES_DEV_PASSWORD}@database:5432/online_store
    volumes:
      - ../:/workspace
      - api_node_modules:/workspace/node_modules
    depends_on:
      database:
        condition: service_healthy

  database:
    image: postgres:17.5-alpine
    environment:
      POSTGRES_DB: online_store
      POSTGRES_USER: app_user
      POSTGRES_PASSWORD: ${POSTGRES_DEV_PASSWORD:?Create POSTGRES_DEV_PASSWORD}
    ports:
      - "127.0.0.1:5432:5432"
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U app_user -d online_store"]
      interval: 5s
      timeout: 3s
      retries: 12

volumes:
  api_node_modules:
  postgres_data:
```

Line-by-line meaning:

| Syntax | Plain meaning | Why it matters |
|---|---|---|
| `name` | Stable Compose project name | Predictable network and volume prefixes |
| `services` | Containers that form the application | Compose manages them as one unit |
| `api` / `database` | Service names and internal DNS names | The API reaches PostgreSQL at host `database`, not `localhost` |
| `image` | Starting image and immutable tag | Avoids building a development runtime before first use |
| `working_dir` | Default directory inside the container | Commands run where the mounted repository appears |
| `command` | Replaces the image's default command | Starts the development watcher defined by `package.json` |
| `ports` | `HOST:CONTAINER` port mapping | Browser reaches API on host 3000; DB is limited to loopback |
| `environment` | Non-secret runtime settings and references | Keeps configuration outside image bytes |
| `${NAME:?message}` | Required host environment variable | Fails early instead of using a blank password |
| `../:/workspace` | Bind mount from host repository to container | Code edits appear immediately inside the API container |
| `api_node_modules:/workspace/node_modules` | Named volume masks host dependencies | Linux container packages do not collide with Windows `node_modules` |
| `depends_on` | Startup dependency with health condition | API waits for a healthy database, though app-level retries are still required |
| `postgres_data` | Docker-managed persistent volume | Database survives ordinary container replacement |
| `healthcheck` | Repeated readiness command | Compose can distinguish starting/unhealthy/healthy |
| top-level `volumes` | Declares named volumes | Docker controls lifecycle independently of containers |

**Acceptable alternatives:** use long mount syntax for clarity and read-only control:

```yaml
volumes:
  - type: bind
    source: ../
    target: /workspace
    read_only: false
  - type: volume
    source: api_node_modules
    target: /workspace/node_modules
```

Use a bind mount for source files that the developer edits. Use a named volume for generated/persistent container data. A bind mount depends on the host path and has write access by default; add `read_only: true` when the container does not need to modify it.

### Lab 27: start, inspect, and stop development safely

1. From the repository root create a local `.env` that is ignored by Git:

```text
POSTGRES_DEV_PASSWORD=REPLACE_WITH_A_RANDOM_LOCAL_ONLY_VALUE
```

2. Validate interpolation and YAML before starting containers:

```powershell
docker compose --env-file .env -f app/compose.dev.yaml config
```

Read the output carefully. Compose substitutes variables, merges defaults, and reports syntax errors. Do not paste rendered output into tickets because it can contain interpolated secrets.

3. Install locked dependencies into the named volume:

```powershell
docker compose --env-file .env -f app/compose.dev.yaml run --rm api npm ci
```

`run` creates a one-off container using the API service configuration. `--rm` removes that container afterward. `npm ci` installs exactly `package-lock.json` and fails if it disagrees with `package.json`.

4. Start the stack:

```powershell
docker compose --env-file .env -f app/compose.dev.yaml up --detach
docker compose --env-file .env -f app/compose.dev.yaml ps
docker compose --env-file .env -f app/compose.dev.yaml logs --follow api
```

5. Open `http://localhost:3000/health`. Expect a successful health response.
6. Change an application source file. The bind mount makes it visible in `/workspace`; the development watcher should restart the API.
7. Inspect networking:

```powershell
docker compose --env-file .env -f app/compose.dev.yaml exec api getent hosts database
docker compose --env-file .env -f app/compose.dev.yaml exec database pg_isready -U app_user -d online_store
```

Compose creates one default network. Each service receives an internal DNS entry equal to its service name. `localhost` inside the API container means the API container itself; PostgreSQL is reached as `database:5432`.

8. Stop containers while keeping database data:

```powershell
docker compose --env-file .env -f app/compose.dev.yaml down
```

9. Start again and verify data still exists. Ordinary `down` removes containers and the project network but retains named volumes.
10. Delete lab data only when you intentionally want a clean database:

```powershell
docker compose --env-file .env -f app/compose.dev.yaml down --volumes
```

`--volumes` is destructive for this local database. Confirm the project name and back up anything needed before running it. Production databases must not be deleted with a Compose cleanup command.

### Lab 28: build the production image correctly

1. Ensure the repository contains real `package.json`, `package-lock.json`, `src/`, tests, and `.dockerignore`. The included `package.json.example` is a teaching template, not a substitute for the application's tested manifest.
2. Validate the Dockerfile without using a stale base-image cache:

```powershell
docker build --pull --tag online-store-api:local --file app/Dockerfile .
```

The final `.` is the build context. `--file` selects a Dockerfile outside the root. `--pull` checks for an updated image matching the pinned base tag; production should also pin approved base-image digests.

3. Inspect layers and configured user:

```powershell
docker history online-store-api:local
docker image inspect online-store-api:local --format '{{.Config.User}}'
```

Expect `appuser`. No layer should contain `.env`, Git metadata, test databases, or package-registry tokens.

4. Run with temporary configuration:

```powershell
docker run --name online-store-api-local --detach --rm `
  --publish 3000:3000 `
  --env-file .env `
  online-store-api:local
docker logs online-store-api-local
docker inspect online-store-api-local --format '{{json .State.Health}}'
```

5. Call `/health`, then stop:

```powershell
docker stop online-store-api-local
```

Because the container was started with `--rm`, Docker removes it after stopping. The image remains.

### Lab 29: tag and publish the candidate to Nexus

1. Use an immutable build version, for example `1.4.2-develop.152-a1b2c3d4`.
2. Log in, tag, push, and log out:

```powershell
$Version = '1.4.2-develop.152-a1b2c3d4'
docker login localhost:8082 --username jenkins-publisher
docker tag online-store-api:local "localhost:8082/online-store-api:$Version"
docker push "localhost:8082/online-store-api:$Version"
docker logout localhost:8082
```

The registry-qualified tag tells Docker where to push. The build number distinguishes repeated CI runs; the short commit identifies source. Do not reuse the same version for different bytes.

3. In Nexus, browse `docker-candidates` and verify the tag.
4. In Jenkins, use the credential-binding pattern from Lab 16 so no human enters a password during automation.
5. After scanning and approval, push the same local image content to ECR, capture the returned `sha256:` digest, sign it, and record it in `release-manifest.json`.

### Lab 30: understand Docker's role in production

- Development Compose optimizes edit/test speed with source bind mounts and local dependencies.
- CI starts from a clean workspace, uses locked dependencies, builds an image, scans it, creates an SBOM, and publishes immutable evidence.
- Staging and production never use source bind mounts, development watchers, local `.env`, or a host-published database.
- Kubernetes supplies configuration, secrets, health probes, scaling, rollout, and service discovery. RDS supplies managed PostgreSQL persistence.
- Production promotes the ECR digest created by the successful build. It does not rebuild from `main` and hope for identical output.

## 15. Kubernetes and EKS implementation

Render locally before applying:

```powershell
helm lint helm/online-store
helm template online-store helm/online-store --namespace dev --values helm/online-store/values-dev.yaml
kubectl apply --server-side --dry-run=server -f rendered.yaml
```

The chart provides:

| Object | Purpose |
|---|---|
| Namespace from Helm command | Environment boundary |
| Deployment | Replicas, image digest, probes, rollout, resources, security context |
| Service | Stable internal ClusterIP |
| Ingress | HTTPS ALB routing |
| ConfigMap | Non-secret runtime configuration |
| ExternalSecret | Synchronizes AWS Secrets Manager into a Kubernetes Secret |
| ServiceAccount | Workload identity boundary |
| HPA | Scales replicas from CPU utilization |
| PDB | Limits voluntary disruption |
| NetworkPolicy | Restricts ingress and egress where the CNI enforces it |

Key syntax:

- `apiVersion` selects the Kubernetes API contract.
- `kind` names the object type.
- `metadata.name` is the object name.
- `spec` declares desired state.
- Deployment `selector` must match pod-template labels.
- `maxUnavailable: 0` and `maxSurge: 1` keep old capacity while one replacement starts.
- `startupProbe` protects slow startup from premature liveness restarts.
- `readinessProbe` removes an unready pod from Service traffic.
- `livenessProbe` restarts a stuck process.
- `requests` influence scheduling; `limits` cap resource use.
- `readOnlyRootFilesystem`, dropped capabilities, and non-root execution reduce container privileges.
- An image digest makes the deployment immutable.

Useful operations:

```powershell
kubectl get pods -n dev
kubectl get services -n dev
kubectl logs deployment/online-store -n dev --tail=100
kubectl rollout status deployment/online-store -n dev
kubectl rollout history deployment/online-store -n dev
kubectl rollout undo deployment/online-store -n dev
helm list -n dev
```

## 16. Jenkinsfile with complete Groovy explanation

The complete pipeline is in `Jenkinsfile`. It is a Declarative Pipeline: the top-level `pipeline {}` block defines allowed directives, while `script {}` provides a small escape hatch for normal Groovy logic.

### Groovy basics used here

- `'single quotes'` create a literal string.
- `"${env.VERSION}"` is a Groovy interpolated string.
- `env.NAME` reads or writes a Jenkins environment variable.
- `params.NAME` reads a build parameter.
- `def value` creates a local dynamically typed variable.
- `if (condition) {}` chooses behavior.
- `env.BRANCH_NAME in ['staging', 'main']` tests membership in a Groovy list.
- A closure is a block passed to a step, for example `retry(2) { sh '...' }`.

### Declarative directives

| Syntax | What it does | Why it matters |
|---|---|---|
| `agent { label 'linux-docker' }` | Allocates a labeled worker | Keeps builds off the controller |
| `tools` | Adds configured Node.js to PATH | Standard tool identity |
| `options` | Adds timeouts, timestamps, retention, and concurrency policy | Prevents stuck or overlapping deployments |
| `parameters` | Accepts controlled runtime input | Digest and Terraform execution are explicit |
| `triggers` | Responds to GitHub events | Automates start of work |
| `environment` | Defines non-secret shared values and credential IDs | Avoids repeated literals |
| `stages` | Orders major delivery phases | Makes execution and failures visible |
| `parallel` | Runs independent checks together | Reduces feedback time |
| `when` | Applies branch or expression conditions | Prevents feature branches deploying production |
| `input` | Pauses for authorized human approval | Protects staging and production |
| `post` | Runs cleanup and result handling | Ensures reports and cleanup happen after failures |

### Important steps

- `checkout scm` retrieves the exact multibranch commit.
- `sh` runs commands on Linux. `powershell` runs a PowerShell script on a Windows agent.
- `credentials()` and `withCredentials` bind secrets temporarily.
- `retry(2)` repeats transient work but must not hide deterministic failures.
- `stash` copies short-lived files between stages/agents. It is not a long-term artifact repository.
- `archiveArtifacts` stores evidence with the Jenkins build.
- `junit` publishes XML test results.
- `cleanWs` removes the workspace after evidence is archived.
- `error()` stops the pipeline deliberately when a promotion digest is missing.

### Failure behavior

Lint, test, scan, build, push, plan, deploy, or smoke-test failures stop later dependent stages. Helm `--atomic` returns to the prior release after a failed upgrade. Jenkins still publishes available reports in `post`. Operators then inspect logs, `helm history`, `kubectl describe`, and CloudWatch before retrying.

For large pipelines, move reusable functions into a versioned Jenkins Shared Library. Keep the `Jenkinsfile` as the readable orchestration contract.

### Lab 31: assemble the Jenkinsfile in safe increments

Do not begin by pasting a 300-line production pipeline and debugging everything at once. Commit each working checkpoint on a feature branch.

#### Checkpoint A: checkout and tool proof

```groovy
pipeline {
    agent { label 'linux-docker' }

    tools {
        nodejs 'nodejs-22-lts'
    }

    options {
        timestamps()
        timeout(time: 30, unit: 'MINUTES')
        skipDefaultCheckout(true)
    }

    stages {
        stage('Checkout') {
            steps {
                checkout scm
                sh 'git rev-parse HEAD'
                sh 'node --version && npm --version'
            }
        }
    }
}
```

1. Save this as `Jenkinsfile` in the repository root.
2. Commit and push to a feature branch.
3. Scan the Multibranch Pipeline if the webhook does not run it.
4. Open **Console Output**. Confirm Jenkins used `linux-docker`, checked out the expected full commit SHA, and found Node/npm.

`pipeline` selects Declarative Pipeline. `agent` reserves a matching worker. `tools` modifies `PATH`. `options` applies operational guardrails. `stages` is the ordered visual structure. `stage` names one phase. `steps` contains runnable Pipeline steps. `checkout scm` uses the exact SCM object supplied by Multibranch, including pull-request commit details.

#### Checkpoint B: deterministic dependency installation

Add after Checkout:

```groovy
stage('Install Dependencies') {
    steps {
        sh 'npm ci --ignore-scripts'
        sh 'npm rebuild'
    }
}
```

`npm ci` removes any existing dependency tree and installs the lock file exactly. `--ignore-scripts` prevents unreviewed lifecycle scripts during the first install. `npm rebuild` then runs required native/lifecycle work explicitly. Whether this split works depends on the real dependency set; test it and document approved exceptions.

#### Checkpoint C: parallel quality checks

```groovy
stage('Quality Tests') {
    parallel {
        stage('Lint') {
            steps { sh 'npm run lint' }
        }
        stage('Unit') {
            steps { sh 'npm run test:unit -- --ci --coverage' }
        }
    }
}
```

`parallel` starts independent child stages at roughly the same time when executors/resources permit. The first `--` belongs to npm and forwards later options to Jest. Only parallelize jobs that do not mutate the same files, ports, or database.

#### Checkpoint D: integration database with guaranteed cleanup

```groovy
stage('Integration Tests') {
    environment {
        POSTGRES_TEST_PASSWORD = credentials('postgres-test-password')
    }
    steps {
        sh 'docker compose -f app/compose.yaml up -d database'
        sh 'npm run test:integration -- --ci'
    }
    post {
        always {
            sh 'docker compose -f app/compose.yaml down --volumes || true'
        }
    }
}
```

Stage-level `post { always { ... } }` runs after success or failure. The test database uses temporary storage, so `--volumes` deliberately resets it. `|| true` prevents a cleanup problem from hiding the original test failure, but cleanup failures should still be monitored on shared agents.

#### Checkpoint E: build only on candidate-producing branches

```groovy
stage('Build Docker Image') {
    when {
        not {
            anyOf {
                branch 'staging'
                branch 'main'
            }
        }
    }
    steps {
        sh 'docker build --pull --tag "$APP_NAME:$VERSION" --file app/Dockerfile .'
    }
}
```

`when` decides whether the stage is eligible. `anyOf` is logical OR. The surrounding `not` allows feature/develop builds but skips staging/main, because those branches must promote an existing digest.

#### Checkpoint F: publish, deploy, and always preserve evidence

Only after tests, scans, local image build, and Nexus test publishing work should you enable ECR, Terraform, Helm, and approvals from the full supplied `Jenkinsfile`. Finish with:

```groovy
post {
    always {
        junit testResults: 'reports/**/*.xml', allowEmptyResults: true
        archiveArtifacts artifacts: 'release-manifest.json,dist/**',
                         allowEmptyArchive: true,
                         fingerprint: true
        cleanWs(deleteDirs: true)
    }
}
```

`junit` converts XML into Jenkins test history. `allowEmptyResults` is useful while a failed early stage produced no report, but alert if expected test reports are routinely missing. `archiveArtifacts` retains small evidence in Jenkins and fingerprints it for traceability. Large packages belong in Nexus. `cleanWs` runs only after evidence collection.

### Lab 32: calculate a dynamic immutable application version

The example uses three identities:

- `1.4.2` — human SemVer base from `package.json`.
- `1.4.2-develop.152-a1b2c3d4` — unique CI/build tag.
- `sha256:...` — immutable registry content digest used for deployment.

Add this stage after checkout:

```groovy
stage('Calculate Version') {
    steps {
        script {
            def baseVersion = sh(
                script: "node -p \"require('./package.json').version\"",
                returnStdout: true
            ).trim()

            def safeBranch = (env.BRANCH_NAME ?: 'detached')
                .toLowerCase()
                .replaceAll(/[^a-z0-9._-]+/, '-')
                .replaceAll(/^-+|-+$/, '')
                .take(30)

            env.GIT_SHA = sh(
                script: 'git rev-parse --short=8 HEAD',
                returnStdout: true
            ).trim()

            env.VERSION = "${baseVersion}-${safeBranch}.${env.BUILD_NUMBER}-${env.GIT_SHA}"
            currentBuild.displayName = "#${env.BUILD_NUMBER} ${env.VERSION}"
        }
        echo "Build version: ${env.VERSION}"
    }
}
```

Line-by-line explanation:

| Groovy | Meaning |
|---|---|
| `script {}` | Allows ordinary Groovy calculations inside Declarative Pipeline |
| `def baseVersion` | Creates a local variable whose type Groovy infers |
| `sh(..., returnStdout: true)` | Runs a Linux command and returns its standard output instead of only an exit code |
| `.trim()` | Removes the trailing newline from shell output |
| `env.BRANCH_NAME ?: 'detached'` | Uses the branch name, or `detached` when the left value is null/false-like; `?:` is the Elvis operator |
| `.replaceAll(/.../, '-')` | Replaces characters unsafe in an image tag with a dash; slash-delimited text is a Groovy regex literal |
| `.take(30)` | Prevents an excessively long branch component |
| `env.BUILD_NUMBER` | Jenkins' increasing job-local build number |
| `env.VERSION = ...` | Saves the value so later stages and shell steps can use it |
| `currentBuild.displayName` | Makes the build easier to identify in the UI |

**Why not run `npm version patch` on every build:** by default it can edit files, create a Git commit, and create a tag. If Jenkins pushes that commit, the webhook can trigger another build and fill history with automation noise. Continuous builds should calculate a version without changing Git.

**Production release alternatives:**

1. A release manager updates `package.json` in a reviewed pull request using `npm version patch --no-git-tag-version`, verifies `package-lock.json`, then creates the signed release tag after production.
2. `semantic-release` analyzes Conventional Commits on protected `main`, calculates MAJOR/MINOR/PATCH, publishes, and creates the tag only after every test succeeds. Its GitHub credential must be narrowly scoped and branch protection must still govern source changes.
3. Calendar versioning can work for products that do not promise SemVer API compatibility. Document the rule and never reuse a released identifier.

### Lab 33: create a Jenkins Shared Library repository

Create a separate repository such as `devops-jenkins-library`:

```text
devops-jenkins-library/
|-- vars/
|   |-- nodeCi.groovy
|   `-- nodeCi.txt
|-- src/
|   `-- com/company/pipeline/Versioning.groovy
|-- resources/
|   `-- com/company/pipeline/defaults.yaml
|-- test/
`-- README.md
```

- `vars/name.groovy` exposes a global Pipeline variable or step named `name`.
- `vars/name.txt` provides help text visible in Jenkins' Global Variable Reference after a successful run.
- `src/` holds normal namespaced Groovy classes.
- `resources/` holds library-owned templates loaded with `libraryResource`.
- `test/` contains library unit tests; use an approved Pipeline unit-test framework.

Example `vars/nodeCi.groovy`:

```groovy
def call(Map config = [:]) {
    def nodeTool = config.get('nodeTool', 'nodejs-22-lts')
    pipeline {
        agent { label config.get('agentLabel', 'linux-docker') }
        tools { nodejs nodeTool }
        options {
            timestamps()
            timeout(time: config.get('timeoutMinutes', 45), unit: 'MINUTES')
            skipDefaultCheckout(true)
        }
        stages {
            stage('Checkout') {
                steps { checkout scm }
            }
            stage('Install') {
                steps { sh 'npm ci' }
            }
            stage('Test') {
                steps { sh 'npm test -- --ci' }
            }
        }
        post {
            always {
                junit testResults: 'reports/**/*.xml', allowEmptyResults: true
                cleanWs(deleteDirs: true)
            }
        }
    }
}
```

`call` lets an application invoke the global variable like a function. `Map config = [:]` means an optional key/value map with an empty-map default. `config.get('key', default)` supplies a default when the caller omits the key.

Application `Jenkinsfile`:

```groovy
@Library('company-ci@v1.2.0') _

nodeCi(
    agentLabel: 'linux-docker',
    nodeTool: 'nodejs-22-lts',
    timeoutMinutes: 60
)
```

`@Library` loads the configured library and version before compilation. The underscore is a harmless annotation target when no explicit import follows. Pin a tag such as `v1.2.0`; a floating branch can change application behavior without an application commit.

### Lab 34: configure the Shared Library in Jenkins

1. Push the library repository and create a reviewed release tag such as `v1.2.0`.
2. In Jenkins select **Manage Jenkins -> System**.
3. Scroll to **Global Trusted Pipeline Libraries**.
4. Select **Add**.
5. Set **Name** to `company-ci`. This must match `@Library('company-ci@...')`.
6. Set **Default version** to a tested tag, for example `v1.2.0`.
7. Decide whether to allow the default version to be overridden. Pinning in each application makes upgrades explicit.
8. Choose **Modern SCM**.
9. Choose **Git** and enter the shared-library repository URL and read-only checkout credential.
10. Select **Save**.
11. Commit the small application Jenkinsfile shown above, push, and watch the branch build retrieve the library.
12. Open the build log and **Pipeline Syntax -> Global Variable Reference** to verify the library documentation appears after a successful load.

**Critical trust warning:** code in a globally trusted Shared Library can call Jenkins internals outside the normal sandbox. Anyone who can merge to that library can potentially control Jenkins. Protect the repository more strictly than an application repository: small owner group, required reviews, signed releases, tests, security review, and read-only retrieval credentials. Use folder-scoped untrusted libraries when full trust is unnecessary.

### Lab 35: connect the final full pipeline to Multibranch

1. Replace placeholders in the supplied `Jenkinsfile` through reviewed non-secret configuration.
2. Confirm every referenced Jenkins tool name, credential ID, agent label, repository, AWS role, cluster, Helm values file, and endpoint exists.
3. Commit on a feature branch.
4. Let the webhook run CI. Feature branches must not publish or deploy.
5. Open a pull request to `develop`; require successful Jenkins checks.
6. Merge. The `develop` child job calculates a unique version, tests, scans, packages, builds, pushes to Nexus/ECR, captures the digest, signs it, archives the release manifest, and deploys development.
7. Copy the digest only from the archived `release-manifest.json` or trusted registry API, not from an informal chat message.
8. Supply that digest to the `staging` branch job and pass the authorized `input` gate.
9. After acceptance, supply the same digest to `main`, approve production, and monitor rollout and service indicators.

This is the complete professional chain: webhook starts discovery, Multibranch selects branch policy, Pipeline-as-Code defines the work, credentials are bound only when required, Nexus/ECR preserve artifacts, and protected promotions move the same digest.

## 17. CI workflow walkthrough

On every pull request:

1. Jenkins checks out the commit.
2. Node/npm version is supplied by the agent/tool configuration.
3. `npm ci --ignore-scripts` installs the lock file without automatically executing dependency scripts; `npm rebuild` runs required native lifecycle work explicitly.
4. ESLint checks code style and likely errors.
5. Jest unit tests exercise functions without external services.
6. Integration tests start ephemeral PostgreSQL using Compose.
7. `npm audit` checks known dependency advisories.
8. Gitleaks checks for committed secrets.
9. Semgrep performs source-code static analysis.
10. Trivy checks dependencies, files, image vulnerabilities, and common misconfiguration.
11. Checkov examines Terraform policy issues.
12. The pinned license checker rejects dependencies prohibited by the example policy; replace the sample deny list with legal counsel's approved policy.
13. The application package and container image are built only on candidate-producing branches.
14. Trivy scans the final image and Syft creates an SBOM.
15. After ECR returns the immutable digest, Cosign signs that digest with an AWS KMS key.

Recommended branch matrix:

| Check | Feature PR | Develop | Staging | Main |
|---|---:|---:|---:|---:|
| Lint/unit/integration | Yes | Yes | Yes | Yes |
| Secret/SAST/dependency/IaC scan | Yes | Yes | Yes | Yes |
| Build candidate | Optional | Yes | No | No |
| Publish Nexus/ECR | No | Yes | No | No |
| DAST/E2E | Limited | Smoke | Full | Smoke plus monitoring |
| Deployment | No | Automatic dev | Approved staging | Protected production |

### Lab 36: run and diagnose the complete CI path

1. In PowerShell switch to a feature branch and make a harmless documentation or test change.
2. Run the application's local lint and unit tests first.
3. Commit and push. Do not select **Build Now** in Jenkins; the purpose is to prove automatic webhook triggering.
4. In GitHub open **Settings -> Webhooks -> Jenkins webhook -> Recent deliveries** and confirm the event returned 2xx.
5. In Jenkins open `online-store -> feature branch -> newest build`.
6. Use the stage view to find the first red stage. Later grey stages were skipped because an earlier dependency failed.
7. Open **Console Output** and search for the first explicit `ERROR`, non-zero exit, failed test name, or scanner policy result. The last exception is often only a consequence.
8. Open **Test Result** for JUnit details and **Artifacts** for retained reports. If neither appears, check whether the producer ran and whether the glob in `junit`/`archiveArtifacts` matches the actual path.
9. Fix the cause locally, rerun the failed command, commit, and push. Do not edit the Jenkins workspace by hand; it will be cleaned and is not source control.
10. After CI succeeds, open a pull request to `develop`. Confirm the Jenkins status is attached to the exact head commit and branch protection prevents merging while it is pending or failed.
11. Merge. Watch the `develop` job run the candidate-only stages: package, image, scans, SBOM, Nexus push, ECR push/signing, manifest archive, and development deployment.
12. Download `release-manifest.json` from the successful build and verify its Git SHA equals the merged commit and its digest begins with `sha256:`.

**Expected result:** every failure is traceable to an exact commit, stage, console line, and test/scanner report; a successful candidate has an immutable digest and release evidence.

**Professional operation:** send notifications with job URL, commit, branch, failing stage, and owner—not secret-containing console excerpts. Track queue time, build duration, failure rate, flaky tests, and mean time to repair. Quarantine is not a substitute for fixing flaky tests.

## 18. CD workflow walkthrough

CD begins only after CI succeeds. Develop creates a release manifest containing repository, tag, digest, and Git SHA. Store this manifest with the build and attach it to the release process.

Staging and main require `RELEASE_DIGEST=sha256:...`. Their build and push stages are skipped. Helm receives `image.repository` plus `image.digest`. This prevents differences caused by rebuilding dependencies, base images, timestamps, or package registries.

Before staging or production deployment, Jenkins verifies the Cosign signature and scans the exact promoted digest again. For an emergency application rollback, an authorized operator supplies an existing `ROLLBACK_REVISION`; the pipeline skips normal promotion, asks for approval, runs `helm rollback`, and waits for the restored Deployment. Terraform rollback remains a separate, reviewed operation because infrastructure state and application revisions have different risks.

Infrastructure changes use a separate reviewed Terraform plan. Application-only releases should not run Terraform. This reduces blast radius and deployment time.

### Lab 37: promote the same digest through staging and production

1. In Jenkins open the successful `develop` build -> **Artifacts -> release-manifest.json**.
2. Record the ECR repository, Git SHA, version, and image digest. Verify the build's tests and scans passed.
3. Open a GitHub pull request from `develop` to `staging`. Put the manifest location and digest in the release evidence, not in source-code secrets.
4. Merge after review. Open Jenkins -> `online-store -> staging -> Build with Parameters`.
5. Paste the approved digest into **RELEASE_DIGEST**. Leave **ROLLBACK_REVISION** empty. Enable Terraform only when the pull request includes reviewed infrastructure changes.
6. Select **Build**.
7. Jenkins skips package/image construction, authenticates to ECR, verifies the signature, rescans the exact digest, and prepares the staging deployment.
8. At **Deploy staging?**, an authorized release manager opens the input page, reviews the digest and evidence, and selects **Proceed**. An unauthorized user must not be able to approve.
9. Jenkins runs `helm upgrade --install --atomic`, waits for rollout, then runs acceptance tests. `--atomic` automatically attempts rollback if the upgrade fails.
10. Product/test owners approve staging acceptance. Open and merge `staging` to `main`.
11. Open the `main` Jenkins child job -> **Build with Parameters** and supply the *same* `RELEASE_DIGEST`.
12. Choose the approved production strategy. For a first lab, use rolling; a real high-risk change may require canary or blue/green automation.
13. At the production input gate, verify change record, incident/on-call coverage, monitoring, database migration compatibility, and rollback digest/revision, then approve.
14. Watch the Kubernetes rollout and service-level indicators, not only the green Jenkins result.
15. Create the release tag and GitHub release only after production health is confirmed. Attach the manifest, SBOM reference, approvals, and rollback information.

If production health degrades:

1. Stop further promotions and declare the incident according to policy.
2. If the prior Helm revision is known-good and data changes are backward-compatible, run the job with **ROLLBACK_REVISION** set to that revision.
3. Approve the explicit rollback gate, watch `helm rollback`, and confirm health.
4. Preserve logs and evidence, communicate status, and perform a blameless review. Do not delete the failed release evidence.

The deployment gate is an authorization and evidence checkpoint. It is not a substitute for automated testing, and it must not ask an approver to decide blindly from a build number alone.

## 19. Development deployment walkthrough

1. Merge a reviewed pull request into `develop`.
2. GitHub sends the webhook.
3. Jenkins completes CI and publishes artifacts.
4. Jenkins authenticates to ECR using its IAM role.
5. ECR returns the immutable digest.
6. Optional Terraform changes are planned and applied when `RUN_TERRAFORM=true`.
7. Jenkins updates kubeconfig using the dev deployment role.
8. Helm deploys to namespace `dev` with `values-dev.yaml`.
9. Jenkins waits for rollout status.
10. Linux and optional Windows smoke tests call the public health endpoint.

Development may use one replica and smaller instances, but it must still use the same basic security and configuration patterns so staging does not reveal avoidable differences.

## 20. Staging deployment walkthrough

1. Confirm the development release manifest and test results.
2. Open the staging promotion pull request.
3. Run Jenkins with the approved digest.
4. The `release-managers` group reviews the change and approves `input`.
5. Helm deploys the same digest using staging values.
6. Run database migration checks before application traffic if the release contains schema changes.
7. Run smoke, integration, E2E, API, and DAST tests.
8. Observe logs, metrics, latency, and errors for a defined soak period.
9. Record approval evidence and test results.

Staging must resemble production but use synthetic or sanitized data. Never copy production personal data casually.

## 21. Production deployment walkthrough

1. Require a reviewed `staging -> main` pull request and signed release tag.
2. Verify the approved digest, SBOM, scan results, change record, migration/rollback plan, and on-call ownership.
3. Require protected Jenkins approval from `production-approvers`.
4. Apply a separately reviewed Terraform plan only if infrastructure changed.
5. Use rolling deployment for low-risk compatible changes. Use canary or blue/green for higher-risk releases.
6. Helm deploys with `--atomic --wait` and production values.
7. Jenkins checks rollout state and the public health endpoint.
8. Monitor error rate, latency, traffic, saturation, and business metrics.
9. Close the change after the observation window.

Database changes should be backward compatible: expand schema, deploy code, migrate data, then contract in a later release.

## 22. Rollback walkthrough

Automatic rollback occurs when `helm upgrade --atomic` cannot produce a healthy release within the timeout.

Manual investigation:

```powershell
helm history online-store -n production
kubectl rollout history deployment/online-store -n production
kubectl describe deployment online-store -n production
kubectl get events -n production --sort-by=.lastTimestamp
kubectl logs deployment/online-store -n production --previous --tail=200
```

Rollback:

```powershell
helm rollback online-store PREVIOUS_REVISION -n production --wait
kubectl rollout status deployment/online-store -n production
```

Do not assume application rollback reverses a database migration. Maintain a separate database recovery plan. Restore from snapshot only after impact analysis because it can discard newer valid data.

## 23. Monitoring and alerting walkthrough

Collect:

- application JSON logs to CloudWatch Logs;
- Kubernetes control-plane logs;
- Prometheus application and cluster metrics;
- Grafana dashboards;
- ALB request, latency, and status metrics;
- RDS CPU, connections, storage, replication, and Performance Insights;
- Jenkins queue, agent, job duration, and failure metrics;
- Nexus storage, request, component, and backup health.

Define service-level indicators for availability, latency, error rate, and correctness. Create actionable alerts with owner, severity, dashboard, runbook, and escalation route. Alert on symptoms before causes where possible. Test alerts and restore procedures regularly.

## 24. Security checklist

- Use GitHub branch protection and code owners.
- Use temporary IAM credentials and least-privilege roles.
- Keep Jenkins and Nexus administration private.
- Never expose the Docker socket to untrusted builds without isolation.
- Scan secrets, source, dependencies, IaC, images, manifests, and staging endpoints.
- Generate and retain an SBOM.
- Sign release images and verify signatures before production admission.
- Use immutable ECR tags and deploy digests.
- Run containers as non-root with read-only filesystems and dropped capabilities.
- Store runtime secrets in Secrets Manager and rotate them.
- Enable TLS everywhere and encrypt storage.
- Patch Jenkins, plugins, agents, Nexus, EKS, nodes, and base images.
- Restrict Kubernetes RBAC and network access.
- Enable CloudTrail, EKS audit logs, and protected audit retention.
- Use WAF, rate limits, secure headers, CSRF protection, dependency pinning, and application authorization tests.

## 25. Troubleshooting guide

| Problem | Check | Likely fix |
|---|---|---|
| GitHub webhook fails | Recent Deliveries and Jenkins access logs | Correct URL/TLS/secret/firewall |
| Jenkins cannot check out | Credential scope and repository permission | Update GitHub App installation |
| `npm ci` fails | `package-lock.json` consistency | Regenerate and commit the lock file through PR |
| Docker permission denied | Agent group membership/socket | Re-login agent or use isolated builder |
| ECR login fails | `aws sts get-caller-identity` | Correct IAM role, region, or repository policy |
| Terraform lock error | Existing S3 lock file and active runs | Confirm no live writer before force-unlock procedures |
| Ansible unreachable | SSH route, key, user, security group | Test SSH from the Linux control node |
| Pod is Pending | `kubectl describe pod` | Add capacity or correct requests/constraints |
| CrashLoopBackOff | current and previous logs | Fix configuration, dependency, probe, or startup failure |
| Ingress no address | AWS Load Balancer Controller logs | Fix controller identity, subnets, or annotations |
| ExternalSecret not ready | ExternalSecret events | Correct SecretStore, IAM, or secret name |
| Helm rollback | `helm history` and events | Fix readiness/probes/config before retrying |

## 26. Cost optimization guide

The major lab costs are EKS control planes, EC2 nodes, NAT gateways, ALBs, RDS, data transfer, CloudWatch ingestion, and Nexus/Jenkins storage.

- Use budgets and cost-allocation tags before provisioning.
- Shut down disposable labs when not in use.
- Use one small dev cluster or namespaces for learning, while keeping production isolated.
- Right-size nodes and use autoscaling or Karpenter after measurement.
- Use Graviton where application compatibility is proven.
- Add VPC endpoints when they reduce NAT processing and improve private access.
- Set log retention instead of retaining verbose logs indefinitely.
- Use ECR and Nexus cleanup policies.
- Right-size RDS and storage autoscaling; use Multi-AZ only where availability requires it.
- Avoid scaling to zero for services with strict latency or availability targets.

## 27. Production-readiness improvements

| Area | Lab | Production |
|---|---|---|
| Jenkins | One controller and static agents | Reproducible controller, ephemeral isolated agents, backups, RBAC, disaster recovery |
| Credentials | Jenkins secret store | Short-lived IAM roles, secret manager, rotation, audit |
| Nexus | Basic repositories | TLS, HA where required, immutable releases, backups, retention, least privilege |
| Terraform | Operator-approved plan | Policy-as-code, environment roles, protected state, drift detection |
| Ansible | Static inventory | Dynamic inventory, checksums, pinned collections, tested roles |
| EKS | Basic managed nodes | Multi-account clusters, autoscaling, add-on lifecycle, admission policies |
| Deployment | Rolling update | Risk-based canary/blue-green, automated analysis, fast rollback |
| Database | Basic RDS | Multi-AZ, replicas if needed, PITR, restore drills, migration controls |
| Observability | Dashboards | SLOs, alert ownership, traces, runbooks, on-call exercises |
| Security | Scanners | Threat modeling, signing, admission verification, penetration testing, incident response |

Maintain runbooks for Jenkins outage, expired certificates, EKS access failure, bad deployment, database saturation, Nexus restore, leaked credential, and region failure. Record recovery-time and recovery-point objectives and test them.

## 28. GitHub commit and pull request procedure

Run from the repository root:

```powershell
git switch -c feature/complete-cicd-platform-guide
git status --short
git add module-08-jenkins-ci-cd/complete-cicd-iac-modern-devops
git diff --cached --stat
git diff --cached
git commit -m "docs(cicd): add complete Jenkins and AWS DevOps guide"
git push --set-upstream origin feature/complete-cicd-platform-guide
gh pr create --base develop --fill
```

`git switch -c` creates and selects the branch. `git status` shows scope. The path-specific `git add` avoids unrelated files. `git diff --cached` reviews the exact proposed commit. `commit` records the snapshot locally. `push --set-upstream` publishes and connects the branch. `gh pr create` opens the review.

Before committing, search for secrets:

```powershell
git grep -n -I -E 'AKIA[0-9A-Z]{16}|BEGIN.*PRIVATE KEY|password\s*=' -- .
```

Also run a dedicated scanner; a regular expression cannot find every secret. If a real credential was committed, rotate it immediately and follow an approved history-cleaning procedure.

## 29. Final validation checklist

### Validation pass 1: architecture completeness

- [x] GitHub, Jenkins, Declarative Groovy, and webhook workflow
- [x] Nexus hosted/proxy/group repositories
- [x] Terraform, Ansible, Docker, Kubernetes, and Helm
- [x] AWS VPC, IAM, ECR, EKS, RDS, S3, Secrets Manager, ALB, and CloudWatch
- [x] Development, staging, and production environments
- [x] Monitoring, logging, security, backups, rollback, and disaster recovery
- [x] Windows PowerShell and Linux-agent responsibilities
- [x] Git commits, pull requests, approvals, releases, and promotion

### Validation pass 2: implementation correctness

- [x] Services and tools have explicit responsibilities.
- [x] Environment configuration is separated.
- [x] Real secrets are not included; placeholders and credential IDs are used.
- [x] Production images are promoted by immutable digest and do not use `latest`.
- [x] Jenkins credentials are bound only around required steps.
- [x] Terraform state uses encrypted S3, versioning, and native lock files.
- [x] Kubernetes startup, readiness, and liveness probes are defined.
- [x] Helm automatic and manual rollback procedures are documented.
- [x] Nexus and ECR have separate, clear roles.
- [x] Node.js uses npm; Maven is limited to Java services.
- [x] PowerShell is used for Windows administration and Linux agents perform Linux tooling.
- [x] The Jenkinsfile uses Declarative Pipeline structure and branch gates.
- [x] Destructive operations require explicit review.

Run these local checks before a real lab:

```powershell
docker compose -f app/compose.yaml config --quiet
terraform -chdir=terraform/environments/dev fmt -check
terraform -chdir=terraform/environments/dev validate
helm lint helm/online-store
ansible-playbook --syntax-check ansible/playbooks/configure-jenkins-agent.yml
```

Validation cannot prove AWS permissions, current regional service availability, application correctness, or production readiness without deploying into an authorized test environment.

## 30. Glossary

- **Agent:** machine that executes Jenkins steps.
- **Artifact:** versioned output of a build, such as a package, image, SBOM, or plan.
- **Blue/green:** two production environments where traffic moves from old to new.
- **Canary:** gradual release to a small traffic percentage before wider rollout.
- **CI:** automatic integration checks on source changes.
- **CD:** automatic or approved promotion and deployment of validated artifacts.
- **Closure:** Groovy code block passed to another operation.
- **Controller:** Jenkins service that schedules jobs and stores configuration.
- **Digest:** content-derived immutable container image identifier.
- **ECR:** AWS container image registry.
- **EKS:** AWS managed Kubernetes control plane.
- **HPA:** Kubernetes Horizontal Pod Autoscaler.
- **IaC:** infrastructure represented as reviewed code.
- **Idempotent:** repeated execution produces the same desired state.
- **Ingress:** Kubernetes external HTTP routing object.
- **Immutable:** replaced rather than edited after creation.
- **Lock file:** prevents concurrent Terraform state modification.
- **Nexus:** repository manager for private and proxied artifacts.
- **PDB:** Pod Disruption Budget limiting voluntary unavailability.
- **Pipeline:** automated sequence of build, test, publish, and deployment stages.
- **Promotion:** moving an already-built artifact to a more critical environment.
- **RPO:** maximum acceptable data loss measured in time.
- **RTO:** maximum acceptable recovery duration.
- **SAST:** static application security testing without running the application.
- **DAST:** security testing against a running application.
- **SBOM:** inventory of software components in an artifact.
- **SLO:** measurable reliability target for a service.
- **State:** Terraform's mapping between configuration and real infrastructure.
- **Webhook:** authenticated HTTP event notification from GitHub to Jenkins.

## Official references

- [Jenkins Pipeline syntax](https://www.jenkins.io/doc/book/pipeline/syntax/)
- [Jenkins Pipeline as Code](https://www.jenkins.io/doc/book/pipeline/pipeline-as-code/)
- [Jenkins Multibranch Pipeline](https://www.jenkins.io/doc/book/pipeline/multibranch/)
- [Jenkins credentials](https://www.jenkins.io/doc/book/using/using-credentials/)
- [Jenkins Shared Libraries](https://www.jenkins.io/doc/book/pipeline/shared-libraries/)
- [Jenkins plugin management](https://www.jenkins.io/doc/book/managing/plugins/)
- [Jenkins controller isolation](https://www.jenkins.io/doc/book/security/controller-isolation/)
- [Jenkins Docker Pipeline](https://www.jenkins.io/doc/book/pipeline/docker/)
- [Jenkins NodeJS plugin](https://plugins.jenkins.io/nodejs/)
- [Jenkins GitHub plugin webhook endpoint](https://plugins.jenkins.io/github/)
- [GitHub branches and merges](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository)
- [GitHub branch protection](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/managing-a-branch-protection-rule)
- [GitHub ignore files](https://docs.github.com/en/get-started/git-basics/ignoring-files)
- [GitHub webhook creation](https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks)
- [GitHub webhook best practices](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks)
- [Terraform S3 backend](https://developer.hashicorp.com/terraform/language/backend/s3)
- [Ansible playbooks](https://docs.ansible.com/projects/ansible-core/devel/playbook_guide/playbooks_intro.html)
- [Ansible Vault](https://docs.ansible.com/projects/ansible/latest/vault_guide/vault.html)
- [Docker build best practices](https://docs.docker.com/build/building/best-practices/)
- [Docker multi-stage builds](https://docs.docker.com/build/building/multi-stage/)
- [Docker volumes](https://docs.docker.com/engine/storage/volumes/)
- [Docker bind mounts](https://docs.docker.com/engine/storage/bind-mounts/)
- [Docker Compose in production](https://docs.docker.com/compose/how-tos/production/)
- [Kubernetes probes](https://kubernetes.io/docs/concepts/workloads/pods/probes/)
- [Kubernetes disruptions](https://kubernetes.io/docs/concepts/workloads/pods/disruptions/)
- [Amazon EKS identity best practices](https://docs.aws.amazon.com/eks/latest/best-practices/identity-and-access-management.html)
- [Nexus repository types](https://help.sonatype.com/en/repository-types.html)
- [Install Nexus Repository](https://help.sonatype.com/en/install-nexus-repository.html)
- [Nexus repository management](https://help.sonatype.com/en/repository-management.html)
- [Nexus Docker authentication](https://help.sonatype.com/en/docker-authentication.html)
- [Nexus npm configuration](https://help.sonatype.com/en/configuring-npm.html)
- [Semantic Versioning](https://semver.org/)
- [npm version](https://docs.npmjs.com/cli/v11/commands/npm-version/)
- [semantic-release on Jenkins](https://semantic-release.gitbook.io/semantic-release/recipes/ci-configurations/jenkins-ci)
