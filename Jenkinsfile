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

              // 2. Crear versión de aplicación con más logging
              echo "🚀 Creando versión de aplicación..."
              sh """
                aws elasticbeanstalk create-application-version \
                  --application-name "${APP_NAME}" \
                  --version-label "${VERSION_LABEL}" \
                  --source-bundle S3Bucket="${BUCKET_NAME}",S3Key="${REPO_NAME}/${ARCHIVE_NAME}"
              """

              // 3. Esperar con más intentos y mejor logging
              echo "⏳ Esperando a que la versión esté procesada..."
              def maxAttempts = 30  // Aumentado a 30 intentos (5 minutos)
              def attempt = 0
              def versionReady = false
              def lastStatus = ""
              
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
                
                if (versionStatus != lastStatus) {
                  echo "Intento ${attempt}/${maxAttempts} - Estado de versión: ${versionStatus}"
                  lastStatus = versionStatus
                }
                
                if (versionStatus == "PROCESSED") {
                  versionReady = true
                  echo "✅ Versión procesada correctamente"
                } else if (versionStatus == "FAILED" || versionStatus == "FAILED_TO_PROCESS") {
                  // Obtener más detalles del error
                  def versionDetails = sh(
                    script: """
                      aws elasticbeanstalk describe-application-versions \
                        --application-name "${APP_NAME}" \
                        --version-labels "${VERSION_LABEL}" \
                        --output json
                    """,
                    returnStdout: true
                  ).trim()
                  echo "❌ Detalles del error: ${versionDetails}"
                  error "❌ La creación de la versión falló con estado: ${versionStatus}"
                }
              }
              
              if (!versionReady) {
                // Obtener más detalles antes de fallar
                def versionDetails = sh(
                  script: """
                    aws elasticbeanstalk describe-application-versions \
                      --application-name "${APP_NAME}" \
                      --version-labels "${VERSION_LABEL}" \
                      --output json
                  """,
                  returnStdout: true
                ).trim()
                echo "❌ Detalles de la versión no procesada: ${versionDetails}"
                error "❌ Tiempo de espera agotado - La versión no está lista después de ${maxAttempts * 10} segundos"
              }

              // 4. Verificar entornos existentes primero
              def envList = sh(
                script: """
                  aws elasticbeanstalk describe-environments \
                    --application-name "${APP_NAME}" \
                    --query "Environments[*].EnvironmentName" \
                    --output text
                """,
                returnStdout: true
              ).trim()
              echo "Entornos existentes: ${envList}"

              // 5. Configuración de entorno
              writeFile file: 'eb-options.json', text: """
              [
                {
                  "Namespace": "aws:elasticbeanstalk:application:environment",
                  "OptionName": "NODE_ENV",
                  "Value": "production"
                }
              ]"""

              // 6. Verificar si el entorno existe de manera más robusta
              def envExists = sh(
                script: """
                  aws elasticbeanstalk describe-environments \
                    --application-name "${APP_NAME}" \
                    --environment-names "${ENV_NAME}" \
                    --query "Environments[0].Status" \
                    --output text 2>/dev/null || echo "NotFound"
                """,
                returnStdout: true
              ).trim()

              if (envExists == "NotFound") {
                echo "🆕 Creando nuevo entorno ${ENV_NAME}"
                sh """
                  aws elasticbeanstalk create-environment \
                    --application-name "${APP_NAME}" \
                    --environment-name "${ENV_NAME}" \
                    --solution-stack-name "${STACK_NAME}" \
                    --version-label "${VERSION_LABEL}" \
                    --option-settings file://eb-options.json
                """
              } else {
                // Obtener más información del entorno existente
                def envDetails = sh(
                  script: """
                    aws elasticbeanstalk describe-environments \
                      --environment-names "${ENV_NAME}" \
                      --query "Environments[0]" \
                      --output json
                  """,
                  returnStdout: true
                ).trim()
                echo "🔄 Entorno existente: ${envDetails}"
                
                echo "🔄 Actualizando entorno existente ${ENV_NAME}"
                sh """
                  aws elasticbeanstalk update-environment \
                    --environment-name "${ENV_NAME}" \
                    --version-label "${VERSION_LABEL}" \
                    --option-settings file://eb-options.json
                """
              }

              // 7. Esperar a que el entorno esté listo con más logging
              echo "⏳ Esperando a que el entorno esté listo..."
              sh """
                aws elasticbeanstalk wait environment-updated \
                  --environment-name "${ENV_NAME}"
              """

              // 8. Obtener URL del entorno
              def envUrl = sh(
                script: """
                  aws elasticbeanstalk describe-environments \
                    --environment-names "${ENV_NAME}" \
                    --query "Environments[0].CNAME" \
                    --output text
                """,
                returnStdout: true
              ).trim()
              
              echo "✅ Despliegue completado exitosamente"
              echo "🌐 URL del entorno: http://${envUrl}"

            } catch (Exception e) {
              // Log adicional para diagnóstico
              echo "❌ Error durante el despliegue: ${e.message}"
              sh "aws elasticbeanstalk describe-application-versions --application-name ${APP_NAME} --output json"
              sh "aws elasticbeanstalk describe-environments --application-name ${APP_NAME} --output json"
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