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
