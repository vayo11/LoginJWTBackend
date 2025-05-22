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
          def nodeVersion = sh(script: 'node -v', returnStdout: true).trim()
          def npmVersion = sh(script: 'npm -v', returnStdout: true).trim()
          echo "✅ Versiones instaladas - Node: ${nodeVersion}, npm: ${npmVersion}"
        }
        cleanWs()
      }
    }

    stage('Obtener Código Fuente') {
      steps {
        checkout scm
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
          sh """
            set +e
            tar --exclude=*.tar.gz --exclude=.git --exclude=node_modules -czf ${ARCHIVE_NAME} .
            true
            set -e
          """
          def size = sh(script: "du -h ${ARCHIVE_NAME} | cut -f1", returnStdout: true).trim()
          echo "📦 Archivo ${ARCHIVE_NAME} creado (Tamaño: ${size})"
        }
      }
    }

    stage('Desplegar en AWS') {
      steps {
        withCredentials([[
          $class: 'AmazonWebServicesCredentialsBinding',
          accessKeyVariable: 'AWS_ACCESS_KEY_ID',
          secretKeyVariable: 'AWS_SECRET_ACCESS_KEY'
        ]]) {
          script {
            echo "⬆️ Subiendo archivo a S3..."
            sh "aws s3 cp ${ARCHIVE_NAME} s3://${BUCKET_NAME}/${REPO_NAME}/${ARCHIVE_NAME} --region ${AWS_REGION}"

            echo "🚀 Creando nueva versión de la aplicación..."
            sh """
              aws elasticbeanstalk create-application-version \
              --application-name ${APP_NAME} \
              --version-label ${VERSION_LABEL} \
              --source-bundle S3Bucket=${BUCKET_NAME},S3Key=${REPO_NAME}/${ARCHIVE_NAME} \
              --region ${AWS_REGION}
            """

            echo "⏳ Esperando a que la versión de la aplicación esté disponible..."
            waitUntil {
              def status = sh(
                script: """aws elasticbeanstalk describe-application-versions \
                  --application-name ${APP_NAME} \
                  --version-labels ${VERSION_LABEL} \
                  --query 'ApplicationVersions[0].Status' \
                  --region ${AWS_REGION} \
                  --output text""",
                returnStdout: true
              ).trim()
              echo "Estado actual de la versión: ${status}"
              return status == "PROCESSED"
            }

            echo "🔄 Actualizando entorno Elastic Beanstalk..."
            sh """
              aws elasticbeanstalk update-environment \
              --environment-name ${ENV_NAME} \
              --version-label ${VERSION_LABEL} \
              --region ${AWS_REGION}
            """
          }
        }
      }
    }
  }

  post {
    success {
      echo '✅ Despliegue completado exitosamente.'
      cleanWs()
    }
    failure {
      echo '❌ Pipeline falló - Revisar los logs para más detalles.'
      cleanWs()
    }
  }
}
