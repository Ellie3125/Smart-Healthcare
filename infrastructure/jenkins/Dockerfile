# Jenkins cho VPS Staging: build image và chạy scripts/deploy-staging.sh qua Docker của host (socket mount trong compose.yaml cùng thư mục).
# 2.580.3-lts-jdk21 (25/11/2026) đã kèm Temurin 21.0.13.1+2 vá CVE-2026-114938 (Java4Shell), nên bỏ bước thay JRE của bản 2.580.2.
FROM jenkins/jenkins:2.580.3-lts-jdk21
USER root
# Chặn lùi về Java chưa vá nếu tag bị đổi.
RUN java -version 2>&1 | grep -q '"21.0.13.1"'
# Docker CLI + Compose plugin từ repo chính thức của Docker (không cài Docker daemon trong container).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
 && install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends docker-ce-cli docker-buildx-plugin docker-compose-plugin \
 && rm -rf /var/lib/apt/lists/*
USER jenkins
# Plugin cần cho Jenkinsfile ở gốc repo; cài sẵn để không phụ thuộc trình cài đặt lần đầu. `github`: nhận webhook push (githubPush).
RUN jenkins-plugin-cli --plugins workflow-aggregator git credentials-binding timestamper github
