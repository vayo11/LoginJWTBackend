pipeline {
  agent any

  environment {
    AWS_REGION     = 'us-east-1'
    APP_NAME       = 'autismoamigo-api-dev'
    REPO_NAME      = 'LoginJWTBackend'
    ENV_NAME       = "${REPO_NAME}-env"
    ARCHIVE_NAME   = "${REPO_NAME}-${BUILD_NUMBER}.tar.gz"
    BUCKET_NAME    = 'autismoamigo-deploy-vayo11'
    // Stack actualizado basado en tu lista disponible
    STACK_NAME     = '64bit Amazon Linux 2023 v6.5.2 running Node.js 18'
    VERSION_LABEL  = "v-${BUILD_NUMBER}"
    PATH           = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/home/ec2-user/.nvm/versions/node/v18.x/bin"
  }

  stages {
    stage('Preparar Entorno') {
      steps {
        script {
          // Verificar Node.js y npm
          try {
            def nodeVersion = sh(script: 'node -v', returnStdout: true).trim()
            def npmVersion = sh(script: 'npm -v', returnStdout: true).trim()
            echo "✅ Versiones instaladas - Node: ${nodeVersion}, npm: ${npmVersion}"
          } catch (Exception e) {
            error """
            [ERROR] Node.js no está disponible para Jenkins.

            Corre esto en tu instancia EC2:
            sudo ln -sf /home/ec2-user/.nvm/versions/node/v18.x/bin/node /usr/local/bin/node
            sudo ln -sf /home/ec2-user/.nvm/versions/node/v18.x/bin/npm /usr/local/bin/npm
            sudo chmod 755 /usr/local/bin/node
            sudo chmod 755 /usr/local/bin/npm
            sudo -u jenkins node -v
            """
          }

          // Limpiar workspace
          cleanWs()
        }
      }
    }

    stage('Obtener Código Fuente') {
      steps {
        checkout([
          $class: 'GitSCM',
          branches: [[name: '*/main']],
          extensions: [[
            $class: 'CleanBeforeCheckout'
          ]],
          userRemoteConfigs: [[
            url: "https://github.com/vayo11/${REPO_NAME}.git",
            credentialsId: 'github-token-id'
          ]]
        ])
      }
    }

    stage('Instalar Dependencias') {
      steps {
        sh 'npm ci --production' // Usar npm ci para instalación limpia
      }
    }

    stage('Empaquetar Aplicación') {
      steps {
        script {
          try {
            // Solución 1: Ignorar el warning de cambios
            sh """
              set +e  # Desactivar fail-on-error temporalmente
              tar --exclude='*.tar.gz' --exclude='.git' --exclude='node_modules' -czf ${ARCHIVE_NAME} . || true
              set -e  # Reactivar fail-on-error
              
              # Verificar que el archivo se creó
              if [ ! -f ${ARCHIVE_NAME} ]; then
                echo "❌ Error: No se pudo crear el archivo ${ARCHIVE_NAME}"
                exit 1
              fi
            """
            
            // Mostrar información del archivo creado
            def fileSize = sh(script: "du -h ${ARCHIVE_NAME} | cut -f1", returnStdout: true).trim()
            echo "📦 Archivo ${ARCHIVE_NAME} creado (Tamaño: ${fileSize})"
            
          } catch (Exception e) {
            error "❌ Error al empaquetar la aplicación: ${e.message}"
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
              // Subir a S3
              echo "⬆️ Subiendo archivo a S3..."
              sh """
                aws s3 cp ${ARCHIVE_NAME} s3://${BUCKET_NAME}/${REPO_NAME}/${ARCHIVE_NAME} \
                  --region ${AWS_REGION}
              """

              // Verificar si el entorno existe
              echo "🔍 Verificando entorno Elastic Beanstalk..."
              def envExists = sh(
                script: """
                  aws elasticbeanstalk describe-environments \
                    --application-name "${APP_NAME}" \
                    --environment-names "${ENV_NAME}" \
                    --query "Environments[0].Status" \
                    --output text 2>/dev/null || echo "None"
                """,
                returnStdout: true
              ).trim()

              if (envExists == "None" || envExists == "Terminated") {
                echo "🆕 Creando nuevo entorno ${ENV_NAME}"
                sh """
                  aws elasticbeanstalk create-environment \
                    --application-name "${APP_NAME}" \
                    --environment-name "${ENV_NAME}" \
                    --solution-stack-name "${STACK_NAME}" \
                    --version-label "${VERSION_LABEL}" \
                    --option-settings \
                      Namespace=aws:elasticbeanstalk:application:environment,OptionName=NODE_ENV,Value=production
                """
              } else {
                echo "🔄 Entorno existente detectado, actualizando..."
                sh """
                  aws elasticbeanstalk create-application-version \
                    --application-name "${APP_NAME}" \
                    --version-label "${VERSION_LABEL}" \
                    --source-bundle S3Bucket="${BUCKET_NAME}",S3Key="${REPO_NAME}/${ARCHIVE_NAME}"

                  aws elasticbeanstalk update-environment \
                    --environment-name "${ENV_NAME}" \
                    --version-label "${VERSION_LABEL}"
                """
              }

            } catch (Exception e) {
              error "❌ Error en el despliegue AWS: ${e.message}"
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
      echo "❌ Pipeline falló - Revisar los logs para más detalles"
      // Opcional: Agrega aquí notificaciones por email si lo deseas
    }
    success {
      echo "✅ Despliegue exitoso en Elastic Beanstalk"
    }
  }
}