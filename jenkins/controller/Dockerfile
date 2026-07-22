ARG JENKINS_IMAGE=jenkins/jenkins:2.516.2-lts-jdk21
FROM ${JENKINS_IMAGE}

COPY --chown=jenkins:jenkins plugins.txt /usr/share/jenkins/ref/plugins.txt
RUN jenkins-plugin-cli --plugin-file /usr/share/jenkins/ref/plugins.txt
