pipeline {
  agent any

  environment {
    AWS_REGION     = 'us-east-1'
    APP_NAME       = 'autismoamigo-dev'
    REPO_NAME      = 'LoginJWTBackend'
    ENV_NAME       = "${REPO_NAME}-env"
    ARCHIVE_NAME   = "${REPO_NAME}-${BUILD_NUMBER}.tar.gz"
    BUCKET_NAME    = 'autismoamigo-deploy-vayo11'
    STACK_NAME     = '64bit Amazon Linux 2023 v6.5.2 running Node.js 22'
    VERSION_LABEL  = "v-${BUILD_NUMBER}"
    PATH           = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/home/ec2-user/.nvm/versions/node/v18.x/bin"
  }

  stages {
    stage('Preparar Entorno') {
      steps {
        script {
          try {
            def nodeVersion = sh(script: 'node -v', returnStdout: true).trim()
            def npmVersion = sh(script: 'npm -v', returnStdout: true).trim()
            echo "✅ Versiones instaladas - Node: ${nodeVersion}, npm: ${npmVersion}"
          } catch (Exception e) {
            error "[ERROR] Node.js/npm no están disponibles: ${e.message}"
          }
          cleanWs()
        }
      }
    }

    stage('Obtener Código Fuente') {
      steps {
        checkout([
          $class: 'GitSCM',
          branches: [[name: '*/main']],
          extensions: [[$class: 'CleanBeforeCheckout']],
          userRemoteConfigs: [[
            url: "https://github.com/vayo11/${REPO_NAME}.git",
            credentialsId: 'github-token-id'
          ]]
        ])
      }
    }

    stage('Instalar Dependencias') {
      steps {
        sh 'npm ci --omit=dev'
      }
    }

    stage('Empaquetar Aplicación') {
      steps {
        script {
          try {
            sh """
              set +e
              tar --exclude='*.tar.gz' --exclude='.git' --exclude='node_modules' -czf ${ARCHIVE_NAME} . || true
              set -e
              [ -f ${ARCHIVE_NAME} ] || { echo "❌ Error al crear ${ARCHIVE_NAME}"; exit 1; }
            """
            def fileSize = sh(script: "du -h ${ARCHIVE_NAME} | cut -f1", returnStdout: true).trim()
            echo "📦 Archivo ${ARCHIVE_NAME} creado (Tamaño: ${fileSize})"
          } catch (Exception e) {
            error "❌ Error al empaquetar: ${e.message}"
          }
        }
      }
    }

    stage('Desplegar en AWS') {
      steps {
        script {
          withCredentials([[
            $class: 'AmazonWebServicesCredentialsBinding',
            credentialsId: 'aws-credentials-id',
            accessKeyVariable: 'AWS_ACCESS_KEY_ID',
            secretKeyVariable: 'AWS_SECRET_ACCESS_KEY'
          ]]) {
            try {
              // 1. Subir a S3
              echo "⬆️ Subiendo a S3..."
              sh "aws s3 cp ${ARCHIVE_NAME} s3://${BUCKET_NAME}/${REPO_NAME}/${ARCHIVE_NAME} --region ${AWS_REGION}"

              // 2. Crear versión de aplicación
              echo "🚀 Creando versión de aplicación..."
              sh """
                aws elasticbeanstalk create-application-version \
                  --application-name "${APP_NAME}" \
                  --version-label "${VERSION_LABEL}" \
                  --source-bundle S3Bucket="${BUCKET_NAME}",S3Key="${REPO_NAME}/${ARCHIVE_NAME}"
              """

              // 3. Esperar activamente a que la versión esté disponible
              echo "⏳ Esperando a que la versión esté procesada..."
              def maxAttempts = 10
              def attempt = 0
              def versionReady = false
              
              while (attempt < maxAttempts && !versionReady) {
                sleep(time: 10, unit: 'SECONDS')
                attempt++
                
                def versionStatus = sh(
                  script: """
                    aws elasticbeanstalk describe-application-versions \
                      --application-name "${APP_NAME}" \
                      --version-labels "${VERSION_LABEL}" \
                      --query "ApplicationVersions[0].Status" \
                      --output text 2>/dev/null || echo "UNPROCESSED"
                  """,
                  returnStdout: true
                ).trim()
                
                echo "Intento ${attempt}/${maxAttempts} - Estado de versión: ${versionStatus}"
                
                if (versionStatus == "PROCESSED") {
                  versionReady = true
                  echo "✅ Versión procesada correctamente"
                } else if (versionStatus == "FAILED") {
                  error "❌ La creación de la versión falló"
                }
              }
              
              if (!versionReady) {
                error "❌ Tiempo de espera agotado - La versión no está lista después de ${maxAttempts * 10} segundos"
              }

              // 4. Crear archivo de opciones
              writeFile file: 'eb-options.json', text: """
              [
                {
                  "Namespace": "aws:elasticbeanstalk:application:environment",
                  "OptionName": "NODE_ENV",
                  "Value": "production"
                }
              ]"""

              // 5. Verificar estado del entorno
              echo "🔍 Verificando entorno..."
              def envInfo = sh(
                script: """
                  aws elasticbeanstalk describe-environments \
                    --application-name "${APP_NAME}" \
                    --environment-names "${ENV_NAME}" \
                    --query "Environments[0]" \
                    --output json 2>/dev/null || echo '{"Status": "NotFound"}'
                """,
                returnStdout: true
              ).trim()
              
              def envJson = readJSON text: envInfo
              def envStatus = envJson.Status ?: "NotFound"
              def envVersion = envJson.VersionLabel ?: ""

              if (envStatus == "NotFound") {
                echo "🆕 Creando nuevo entorno"
                sh """
                  aws elasticbeanstalk create-environment \
                    --application-name "${APP_NAME}" \
                    --environment-name "${ENV_NAME}" \
                    --solution-stack-name "${STACK_NAME}" \
                    --version-label "${VERSION_LABEL}" \
                    --option-settings file://eb-options.json
                """
              } else {
                echo "🔄 Actualizando entorno existente (Estado: ${envStatus}, Versión actual: ${envVersion})"
                sh """
                  aws elasticbeanstalk update-environment \
                    --environment-name "${ENV_NAME}" \
                    --version-label "${VERSION_LABEL}" \
                    --option-settings file://eb-options.json
                """
              }

              // 6. Esperar a que el entorno esté listo
              echo "⏳ Esperando a que el entorno esté listo..."
              sh """
                aws elasticbeanstalk wait environment-updated \
                  --environment-name "${ENV_NAME}"
              """

              echo "✅ Despliegue completado exitosamente"

            } catch (Exception e) {
              error "❌ Error en despliegue AWS: ${e.message}"
            }
          }
        }
      }
    }
  }

  post {
    always {
      archiveArtifacts artifacts: '*.tar.gz', onlyIfSuccessful: false
      cleanWs()
    }
    failure {
      echo "❌ Pipeline falló - Revisar logs"
    }
    success {
      echo "✅ Despliegue exitoso"
    }
  }
}