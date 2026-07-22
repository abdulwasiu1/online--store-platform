pipeline {
    agent { label 'linux-docker' }

    tools {
        nodejs 'nodejs-22-lts'
    }

    options {
        timestamps()
        ansiColor('xterm')
        timeout(time: 90, unit: 'MINUTES')
        buildDiscarder(logRotator(numToKeepStr: '30', artifactNumToKeepStr: '10'))
        disableConcurrentBuilds(abortPrevious: true)
        skipDefaultCheckout(true)
    }

    parameters {
        booleanParam(name: 'RUN_TERRAFORM', defaultValue: false, description: 'Apply reviewed infrastructure changes for the branch environment')
        string(name: 'RELEASE_DIGEST', defaultValue: '', description: 'Approved sha256 image digest required by staging and main')
        string(name: 'ROLLBACK_REVISION', defaultValue: '', description: 'Existing Helm revision to restore; leave blank for a normal deployment')
        choice(name: 'PRODUCTION_STRATEGY', choices: ['rolling', 'canary', 'blue-green'], description: 'Production deployment strategy')
    }

    triggers {
        githubPush()
    }

    environment {
        APP_NAME = 'online-store-api'
        AWS_REGION = 'YOUR_AWS_REGION'
        AWS_ACCOUNT_ID = 'YOUR_AWS_ACCOUNT_ID'
        ECR_REPOSITORY = 'YOUR_ECR_REPOSITORY'
        EKS_CLUSTER_NAME = 'YOUR_EKS_CLUSTER_NAME'
        NEXUS_RAW_URL = 'https://YOUR_NEXUS_URL/repository/app-releases'
        NEXUS_DOCKER_HOST = 'YOUR_NEXUS_DOCKER_HOST'
        NEXUS_CREDENTIALS_ID = 'nexus-publisher'
        HELM_RELEASE = 'online-store'
        COSIGN_KEY = 'awskms:///alias/online-store-cosign'
        SOURCE_DATE_EPOCH = '0'
    }

    stages {
        stage('Checkout') {
            steps {
                checkout scm
                sh 'git status --short'
            }
        }

        stage('Version and Promotion Input') {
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
                    env.GIT_SHA = sh(script: 'git rev-parse --short=8 HEAD', returnStdout: true).trim()
                    env.VERSION = "${baseVersion}-${safeBranch}.${env.BUILD_NUMBER}-${env.GIT_SHA}"
                    currentBuild.displayName = "#${env.BUILD_NUMBER} ${env.VERSION}"
                    if (env.BRANCH_NAME in ['staging', 'main'] && !params.ROLLBACK_REVISION?.trim()) {
                        if (!params.RELEASE_DIGEST?.startsWith('sha256:')) {
                            error('Staging and production require an approved RELEASE_DIGEST beginning with sha256:')
                        }
                        env.IMAGE_DIGEST = params.RELEASE_DIGEST
                    }
                    env.ECR_IMAGE = "${env.AWS_ACCOUNT_ID}.dkr.ecr.${env.AWS_REGION}.amazonaws.com/${env.ECR_REPOSITORY}"
                }
            }
        }

        stage('Install Dependencies') {
            steps {
                sh 'npm ci --ignore-scripts'
                sh 'npm rebuild'
            }
        }

        stage('Quality Tests') {
            parallel {
                stage('Lint') {
                    steps { sh 'npm run lint' }
                }
                stage('Unit Tests') {
                    steps { sh 'npm run test:unit -- --ci --coverage' }
                }
                stage('Integration Tests') {
                    environment {
                        POSTGRES_TEST_PASSWORD = credentials('postgres-test-password')
                    }
                    steps {
                        sh 'docker compose -f app/compose.yaml up -d database'
                        retry(2) { sh 'npm run test:integration -- --ci' }
                    }
                    post {
                        always { sh 'docker compose -f app/compose.yaml down --volumes || true' }
                    }
                }
            }
        }

        stage('Security and Policy Checks') {
            parallel {
                stage('Dependency Audit') {
                    steps { sh 'npm audit --audit-level=high' }
                }
                stage('Secret Scan') {
                    steps { sh 'gitleaks detect --source . --no-banner --redact' }
                }
                stage('Source and IaC Scan') {
                    steps {
                        sh 'semgrep scan --config auto --error --metrics=off src'
                        sh 'trivy fs --exit-code 1 --severity HIGH,CRITICAL --scanners vuln,misconfig .'
                        sh 'checkov -d terraform --quiet --compact'
                    }
                }
                stage('License Policy') {
                    steps {
                        sh 'npm run license:check'
                    }
                }
            }
        }

        stage('Package Application') {
            when { not { anyOf { branch 'staging'; branch 'main' } } }
            steps {
                sh 'mkdir -p dist'
                sh 'npm pack --pack-destination dist'
                stash name: 'application-package', includes: 'dist/*.tgz', useDefaultExcludes: false
            }
        }

        stage('Publish Package to Nexus') {
            when { branch 'develop' }
            steps {
                unstash 'application-package'
                withCredentials([usernamePassword(credentialsId: env.NEXUS_CREDENTIALS_ID, usernameVariable: 'NEXUS_USER', passwordVariable: 'NEXUS_PASSWORD')]) {
                    sh '''
                        set +x
                        PACKAGE_FILE=$(find dist -name "*.tgz" -type f | head -n 1)
                        curl --fail --silent --show-error \
                          --user "$NEXUS_USER:$NEXUS_PASSWORD" \
                          --upload-file "$PACKAGE_FILE" \
                          "$NEXUS_RAW_URL/$APP_NAME/$VERSION/$(basename "$PACKAGE_FILE")"
                    '''
                }
            }
        }

        stage('Build Docker Image') {
            when { not { anyOf { branch 'staging'; branch 'main' } } }
            steps {
                sh 'docker build --pull --tag "$APP_NAME:$VERSION" --file app/Dockerfile .'
            }
        }

        stage('Scan and SBOM Candidate') {
            when { not { anyOf { branch 'staging'; branch 'main' } } }
            steps {
                sh 'trivy image --exit-code 1 --severity HIGH,CRITICAL "$APP_NAME:$VERSION"'
                sh 'syft "$APP_NAME:$VERSION" -o cyclonedx-json=dist/sbom.cdx.json'
            }
        }

        stage('Push Candidate to Nexus Docker') {
            when { branch 'develop' }
            steps {
                withCredentials([usernamePassword(credentialsId: env.NEXUS_CREDENTIALS_ID, usernameVariable: 'NEXUS_USER', passwordVariable: 'NEXUS_PASSWORD')]) {
                    sh '''
                        set +x
                        echo "$NEXUS_PASSWORD" | docker login "$NEXUS_DOCKER_HOST" --username "$NEXUS_USER" --password-stdin
                        docker tag "$APP_NAME:$VERSION" "$NEXUS_DOCKER_HOST/$APP_NAME:$VERSION"
                        docker push "$NEXUS_DOCKER_HOST/$APP_NAME:$VERSION"
                        docker logout "$NEXUS_DOCKER_HOST"
                    '''
                }
            }
        }

        stage('Push Approved Image to ECR') {
            when { branch 'develop' }
            steps {
                sh 'aws sts get-caller-identity'
                sh 'aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com"'
                sh 'docker tag "$APP_NAME:$VERSION" "$ECR_IMAGE:$VERSION"'
                sh 'docker push "$ECR_IMAGE:$VERSION"'
                script {
                    env.IMAGE_DIGEST = sh(script: 'aws ecr describe-images --repository-name "$ECR_REPOSITORY" --image-ids imageTag="$VERSION" --query "imageDetails[0].imageDigest" --output text', returnStdout: true).trim()
                }
                sh 'cosign sign --yes --key "$COSIGN_KEY" "$ECR_IMAGE@$IMAGE_DIGEST"'
                sh '''
                    printf '{"repository":"%s","tag":"%s","digest":"%s","gitSha":"%s"}\n' \
                      "$ECR_IMAGE" "$VERSION" "$IMAGE_DIGEST" "$GIT_SHA" > release-manifest.json
                '''
                archiveArtifacts artifacts: 'release-manifest.json,dist/sbom.cdx.json', fingerprint: true
            }
        }

        stage('Verify Promoted Image') {
            when {
                allOf {
                    anyOf { branch 'staging'; branch 'main' }
                    expression { return !params.ROLLBACK_REVISION?.trim() }
                }
            }
            steps {
                sh 'aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com"'
                sh 'cosign verify --key "$COSIGN_KEY" "$ECR_IMAGE@$IMAGE_DIGEST"'
                sh 'trivy image --exit-code 1 --severity HIGH,CRITICAL "$ECR_IMAGE@$IMAGE_DIGEST"'
            }
        }

        stage('Terraform Validate and Plan') {
            when {
                expression { return params.RUN_TERRAFORM && !params.ROLLBACK_REVISION?.trim() }
            }
            steps {
                script {
                    env.DEPLOY_ENV = env.BRANCH_NAME == 'main' ? 'production' : (env.BRANCH_NAME == 'staging' ? 'staging' : 'dev')
                }
                sh 'terraform -chdir=terraform/environments/$DEPLOY_ENV init -backend-config=backend.hcl'
                sh 'terraform -chdir=terraform/environments/$DEPLOY_ENV fmt -check'
                sh 'terraform -chdir=terraform/environments/$DEPLOY_ENV validate'
                sh 'terraform -chdir=terraform/environments/$DEPLOY_ENV plan -out=tfplan'
                stash name: 'terraform-plan', includes: "terraform/environments/${env.DEPLOY_ENV}/tfplan", useDefaultExcludes: false
            }
        }

        stage('Terraform Apply Development') {
            when {
                allOf {
                    branch 'develop'
                    expression { return params.RUN_TERRAFORM }
                }
            }
            steps {
                unstash 'terraform-plan'
                sh 'terraform -chdir=terraform/environments/dev apply -auto-approve tfplan'
            }
        }

        stage('Deploy Development') {
            when { branch 'develop' }
            steps {
                sh 'aws eks update-kubeconfig --name "$EKS_CLUSTER_NAME" --region "$AWS_REGION"'
                sh 'helm upgrade --install "$HELM_RELEASE" helm/online-store --namespace dev --create-namespace --values helm/online-store/values-dev.yaml --set image.repository="$ECR_IMAGE" --set image.digest="$IMAGE_DIGEST" --atomic --wait --timeout 10m'
                sh 'kubectl rollout status deployment/online-store -n dev --timeout=5m'
                sh './scripts/smoke-test.sh https://dev.YOUR_DOMAIN_NAME/health'
            }
        }

        stage('Windows Client Verification') {
            when { branch 'develop' }
            agent { label 'windows' }
            steps {
                powershell './scripts/smoke-test.ps1 -Url "https://dev.YOUR_DOMAIN_NAME/health"'
            }
        }

        stage('Approve and Deploy Staging') {
            when {
                allOf {
                    branch 'staging'
                    expression { return !params.ROLLBACK_REVISION?.trim() }
                }
            }
            input {
                message 'Promote the approved digest to staging?'
                ok 'Deploy staging'
                submitter 'release-managers'
            }
            steps {
                script {
                    if (params.RUN_TERRAFORM) {
                        unstash 'terraform-plan'
                        sh 'terraform -chdir=terraform/environments/staging apply tfplan'
                    }
                }
                sh 'aws eks update-kubeconfig --name "$EKS_CLUSTER_NAME" --region "$AWS_REGION"'
                sh 'helm upgrade --install "$HELM_RELEASE" helm/online-store --namespace staging --create-namespace --values helm/online-store/values-staging.yaml --set image.repository="$ECR_IMAGE" --set image.digest="$IMAGE_DIGEST" --atomic --wait --timeout 10m'
                sh './scripts/smoke-test.sh https://staging.YOUR_DOMAIN_NAME/health'
                sh 'npm run test:e2e -- --baseUrl=https://staging.YOUR_DOMAIN_NAME'
            }
        }

        stage('Production Plan Approval') {
            when {
                allOf {
                    branch 'main'
                    expression { return !params.ROLLBACK_REVISION?.trim() }
                }
            }
            input {
                message 'Approve the reviewed production digest and deployment plan?'
                ok 'Deploy production'
                submitter 'production-approvers'
            }
            steps {
                echo "Deploying ${env.IMAGE_DIGEST} with ${params.PRODUCTION_STRATEGY} strategy"
            }
        }

        stage('Terraform Apply Production') {
            when {
                allOf {
                    branch 'main'
                    expression { return params.RUN_TERRAFORM && !params.ROLLBACK_REVISION?.trim() }
                }
            }
            steps {
                unstash 'terraform-plan'
                sh 'terraform -chdir=terraform/environments/production apply tfplan'
            }
        }

        stage('Deploy and Verify Production') {
            when {
                allOf {
                    branch 'main'
                    expression { return !params.ROLLBACK_REVISION?.trim() }
                }
            }
            steps {
                sh 'aws eks update-kubeconfig --name "$EKS_CLUSTER_NAME" --region "$AWS_REGION"'
                sh 'helm upgrade --install "$HELM_RELEASE" helm/online-store --namespace production --create-namespace --values helm/online-store/values-production.yaml --set image.repository="$ECR_IMAGE" --set image.digest="$IMAGE_DIGEST" --atomic --wait --timeout 15m'
                sh 'kubectl rollout status deployment/online-store -n production --timeout=10m'
                retry(3) { sh './scripts/smoke-test.sh https://YOUR_DOMAIN_NAME/health' }
            }
        }

        stage('Approved Helm Rollback') {
            when {
                allOf {
                    anyOf { branch 'staging'; branch 'main' }
                    expression { return params.ROLLBACK_REVISION?.trim() }
                }
            }
            input {
                message 'Approve restoration of the requested existing Helm revision?'
                ok 'Run rollback'
                submitter 'release-managers,production-approvers'
            }
            steps {
                script {
                    env.ROLLBACK_NAMESPACE = env.BRANCH_NAME == 'main' ? 'production' : 'staging'
                }
                sh 'aws eks update-kubeconfig --name "$EKS_CLUSTER_NAME" --region "$AWS_REGION"'
                sh 'helm rollback "$HELM_RELEASE" "$ROLLBACK_REVISION" --namespace "$ROLLBACK_NAMESPACE" --wait --timeout 15m'
                sh 'kubectl rollout status deployment/online-store --namespace "$ROLLBACK_NAMESPACE" --timeout=10m'
            }
        }
    }

    post {
        always {
            junit testResults: 'reports/**/*.xml', allowEmptyResults: true
            archiveArtifacts artifacts: 'coverage/**,reports/**,dist/**', allowEmptyArchive: true, fingerprint: true
            cleanWs(deleteDirs: true, notFailBuild: true)
        }
        failure {
            echo 'Pipeline failed. Helm --atomic rolls back failed upgrades; verify with helm history and kubectl rollout history.'
        }
        success {
            echo "Pipeline ${env.BUILD_TAG} completed successfully."
        }
    }
}
