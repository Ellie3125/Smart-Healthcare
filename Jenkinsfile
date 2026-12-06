// Tự build và deploy VPS Staging khi nhánh staging có commit mới. Jenkins chạy trên chính VPS (infrastructure/jenkins/),
// build image tại chỗ (không registry) rồi chạy scripts/deploy-staging.sh. Secret: credential "staging-env" (Secret file),
// nội dung là .env.staging do trưởng nhóm tải lên; 5 dòng *_IMAGE trong đó được thay bằng tag của commit đang build.
// Chatbot chạy thường trực (chốt 18/11/2026); OLLAMA_BASE_URL trống thì chatbot ở trạng thái tạm ngưng.
pipeline {
  agent any
  // GitHub gọi /github-webhook/ khi push (OPS-003). Poll 5 phút giữ nguyên tới khi webhook chạy ổn (Recent Deliveries 200),
  // sau đó có thể giãn ra làm dự phòng.
  triggers {
    githubPush()
    pollSCM('H/5 * * * *')
  }
  options {
    disableConcurrentBuilds()
    timeout(time: 60, unit: 'MINUTES')
    buildDiscarder(logRotator(numToKeepStr: '20'))
    timestamps()
  }
  parameters {
    booleanParam(name: 'SEED', defaultValue: false, description: 'Seed dữ liệu giả lập (lần deploy đầu hoặc làm mới dữ liệu demo)')
    booleanParam(name: 'TUNNEL', defaultValue: false, description: 'Bật cloudflared (cần CLOUDFLARE_TUNNEL_TOKEN thật trong staging-env)')
  }
  environment {
    // Trùng tên project khi deploy tay để dùng chung volume DB.
    COMPOSE_PROJECT_NAME = 'smart-healthcare'
    CI_ENV = '.env.staging.ci'
  }
  stages {
    stage('Test') {
      steps {
        // Toàn bộ test (cả SqlServerTests) chạy trong container SDK ghim tag, test đỏ thì dừng trước khi build và deploy.
        // Test DB dùng SQL Server tạm: container và mạng riêng của build, mật khẩu sinh ngẫu nhiên, không mở cổng,
        // xóa ở post. Không đụng DB Staging. Cùng image SQL với compose.yaml.
        // Jenkins mount /var/jenkins_home cùng đường dẫn trên host nên Docker của host thấy $WORKSPACE.
        sh '''#!/usr/bin/env bash
          set -euo pipefail
          NAME="ci-sql-$BUILD_NUMBER"
          TAG=$(git rev-parse --short=12 HEAD)
          export MSSQL_SA_PASSWORD="Aa1!$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \\n')"
          docker network create "$NAME" >/dev/null
          docker run -d --name "$NAME" --network "$NAME" --network-alias sql --memory 2g \
            -e ACCEPT_EULA=Y -e MSSQL_PID=Developer -e MSSQL_MEMORY_LIMIT_MB=1536 -e MSSQL_SA_PASSWORD \
            mcr.microsoft.com/mssql/server:2022-CU27-ubuntu-22.04 >/dev/null
          ready=0
          for _ in $(seq 40); do
            if docker exec -e SQLCMDPASSWORD="$MSSQL_SA_PASSWORD" "$NAME" \
              /opt/mssql-tools18/bin/sqlcmd -C -S localhost -U sa -Q "SELECT 1" -b >/dev/null 2>&1; then ready=1; break; fi
            sleep 3
          done
          [ "$ready" = 1 ] || { echo "SQL Server tạm không sẵn sàng sau 2 phút"; docker logs --tail 50 "$NAME"; exit 1; }

          # Migrate DB test bằng đúng migration bundle của commit này; build-images.sh sau đó dùng lại cache.
          docker build -q -f infrastructure/docker/backend.Dockerfile --target migrator \
            -t "sh-local/smart-healthcare/migrator:$TAG" backend >/dev/null
          export MIGRATION_CONNECTION="Server=sql;Database=SmartHealthcare_Test_Docker;User Id=sa;Password=$MSSQL_SA_PASSWORD;TrustServerCertificate=True"
          # Bundle dựng host của Api nên cần thêm ConnectionStrings__SmartHealthcare (như migrator trong compose.dev.yaml).
          export ConnectionStrings__SmartHealthcare="$MIGRATION_CONNECTION"
          docker run --rm --network "$NAME" -e MIGRATION_CONNECTION -e ConnectionStrings__SmartHealthcare \
            "sh-local/smart-healthcare/migrator:$TAG"

          export ConnectionStrings__SmartHealthcareTest="$MIGRATION_CONNECTION"
          docker run --rm --network "$NAME" --user "$(id -u):$(id -g)" -e ConnectionStrings__SmartHealthcareTest \
            -e HOME=/tmp -e DOTNET_CLI_HOME=/tmp -e DOTNET_NOLOGO=1 -e NUGET_PACKAGES=/ws/.nuget-cache \
            -v "$WORKSPACE:/ws" -w /ws/backend mcr.microsoft.com/dotnet/sdk:10.0.404 \
            dotnet test SmartHealthcare.slnx -c Release 2>&1 | tee test.log
          # Test bị bỏ qua nghĩa là không tới được DB test: coi là lỗi.
          grep -q 'skipped:' test.log
          if grep -Eq 'skipped: *[1-9]' test.log; then echo "Có test bị bỏ qua"; exit 1; fi
        '''
      }
      post {
        always {
          sh 'docker rm -f "ci-sql-$BUILD_NUMBER" >/dev/null 2>&1 || true; docker network rm "ci-sql-$BUILD_NUMBER" >/dev/null 2>&1 || true'
        }
      }
    }
    stage('Build và deploy') {
      steps {
        withCredentials([file(credentialsId: 'staging-env', variable: 'ENV_SRC')]) {
          sh '''#!/usr/bin/env bash
            set -euo pipefail
            TAG=$(git rev-parse --short=12 HEAD)
            PUBLIC_HOST=$(grep -E '^PUBLIC_HOST=' "$ENV_SRC" | cut -d= -f2-)
            PUSH=0 REGISTRY=sh-local TAG="$TAG" PATIENT_PORTAL_URL="https://$PUBLIC_HOST" scripts/build-images.sh

            umask 077
            cp "$ENV_SRC" "$CI_ENV"
            chmod 600 "$CI_ENV"
            for n in api worker migrator web chatbot; do
              var="$(echo "$n" | tr '[:lower:]' '[:upper:]')_IMAGE"
              sed -i "/^${var}=/d" "$CI_ENV"
              echo "${var}=sh-local/smart-healthcare/$n:$TAG" >> "$CI_ENV"
            done

            SKIP_TUNNEL=1; [ "$TUNNEL" = true ] && SKIP_TUNNEL=0
            SEED_FLAG=0; [ "$SEED" = true ] && SEED_FLAG=1
            ENV_FILE="$CI_ENV" SKIP_PULL=1 SKIP_TUNNEL=$SKIP_TUNNEL SEED=$SEED_FLAG CHATBOT=1 scripts/deploy-staging.sh

            code=$(docker compose --env-file "$CI_ENV" -f compose.yaml -f compose.staging.yaml exec -T web \
              curl -s -o /dev/null -w '%{http_code}' -H 'Host: localhost' http://localhost/healthz)
            echo "healthz: $code"
            [ "$code" = 200 ]
          '''
        }
      }
    }
    stage('Tunnel webhook') {
      // Tunnel Cloudflare riêng cho /github-webhook/ (OPS-004). Đặc quyền tối thiểu: token nằm ở credential riêng
      // "jenkins-hook-tunnel" (Secret text), chỉ stage này nhận; stage deploy không thấy token, stage này không thấy staging-env.
      // Chưa có credential thì bỏ qua (Jenkins vẫn kiểm repo theo pollSCM). Chỉ tạo lại container khi token đổi; không in token.
      steps {
        script {
          try {
            withCredentials([string(credentialsId: 'jenkins-hook-tunnel', variable: 'HOOK_TOKEN')]) {
              sh '''#!/usr/bin/env bash
            set -euo pipefail
            NAME=sh-jenkins-hook
            if [ -z "${HOOK_TOKEN:-}" ]; then
              echo "Credential jenkins-hook-tunnel rỗng: bỏ qua tunnel webhook."
              exit 0
            fi
            SUM=$(printf '%s' "$HOOK_TOKEN" | sha256sum | cut -c1-16)
            # Cùng mạng Docker với container Jenkins để cloudflared gọi được http://jenkins:8080.
            NET=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$(hostname)" | awk '{print $1}')
            CUR=$(docker inspect -f '{{index .Config.Labels "sh.token-sum"}} {{.State.Running}}' "$NAME" 2>/dev/null || true)
            if [ "$CUR" = "$SUM true" ]; then
              echo "Tunnel webhook đang chạy, token không đổi."
              exit 0
            fi
            docker rm -f "$NAME" >/dev/null 2>&1 || true
            TUNNEL_TOKEN="$HOOK_TOKEN" docker run -d --name "$NAME" --restart unless-stopped --memory 128m \
              --network "$NET" --label "sh.token-sum=$SUM" -e TUNNEL_TOKEN \
              cloudflare/cloudflared:2025.11.1 tunnel --no-autoupdate run >/dev/null
            echo "Đã bật tunnel webhook ($NAME) trên mạng $NET."
          '''
            }
          } catch (err) {
            // Chỉ nuốt lỗi "chưa tạo credential"; lỗi khác (docker...) vẫn làm stage đỏ.
            if (!(err.message ?: '').contains("'jenkins-hook-tunnel'")) { throw err }
            echo 'Chưa có credential jenkins-hook-tunnel: bỏ qua tunnel webhook.'
          }
        }
      }
    }
    stage('Dọn image cũ') {
      steps {
        // Giữ 2 tag mới nhất mỗi image để rollback nhanh.
        sh '''#!/usr/bin/env bash
          for n in api worker migrator web chatbot; do
            docker images "sh-local/smart-healthcare/$n" --format '{{.Tag}}' | tail -n +3 \
              | xargs -r -I{} docker rmi "sh-local/smart-healthcare/$n:{}" || true
          done
          docker image prune -f
        '''
      }
    }
  }
  post {
    always { sh 'rm -f "$CI_ENV"' }
  }
}
