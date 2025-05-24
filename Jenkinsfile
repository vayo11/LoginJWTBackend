pipeline {
  agent any

  environment {
    AWS_REGION     = 'us-east-1'
    APP_NAME       = 'autismoamigo-dev'
    REPO_NAME      = 'LoginJWTBackend'
    ENV_NAME       = "${REPO_NAME}-env"
    ARCHIVE_NAME   = "${REPO_NAME}-${BUILD_NUMBER}.tar.gz"
    BUCKET_NAME    = 'autismoamigo-deploy-vayo11'
    VERSION_LABEL  = "v-${BUILD_NUMBER}"
    PATH           = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/home/ec2-user/.nvm/versions/node/v18.x/bin"
  }

  stages {
    stage('Preparar Entorno') {
      steps {
        script {
          sh 'node -v'
          sh 'npm -v'
          echo "✅ Node y npm verificados"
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
          sh '''
            set -euo pipefail
            tar --exclude=*.tar.gz --exclude=.git --exclude=node_modules -czf ${ARCHIVE_NAME} .
            echo "📦 Archivo ${ARCHIVE_NAME} creado (Tamaño: $(du -h ${ARCHIVE_NAME} | cut -f1))"
          '''
        }
      }
    }

    stage('Desplegar en AWS') {
      steps {
        withCredentials([[$class: 'AmazonWebServicesCredentialsBinding', credentialsId: 'aws-credentials-id']]) {
          script {
            echo "🔍 Verificando aplicación Elastic Beanstalk..."
            sh """
              aws elasticbeanstalk describe-applications \
              --application-name ${APP_NAME} \
              --region ${AWS_REGION}
            """

            echo "🔍 Verificando entorno ${ENV_NAME}..."
            sh """
              aws elasticbeanstalk describe-environments \
              --application-name ${APP_NAME} \
              --environment-names ${ENV_NAME} \
              --region ${AWS_REGION}
            """

            echo "⬆️ Subiendo a S3..."
            sh "aws s3 cp ${ARCHIVE_NAME} s3://${BUCKET_NAME}/${REPO_NAME}/${ARCHIVE_NAME} --region ${AWS_REGION}"

            echo "🚀 Creando versión de aplicación..."
            sh """
              aws elasticbeanstalk create-application-version \
              --application-name ${APP_NAME} \
              --version-label ${VERSION_LABEL} \
              --source-bundle S3Bucket=${BUCKET_NAME},S3Key=${REPO_NAME}/${ARCHIVE_NAME} \
              --region ${AWS_REGION}
            """

            echo "⏳ Esperando que la versión esté disponible..."
            timeout(time: 2, unit: 'MINUTES') {
              waitUntil {
                def status = sh(script: """
                  aws elasticbeanstalk describe-application-versions \
                  --application-name ${APP_NAME} \
                  --version-labels ${VERSION_LABEL} \
                  --query 'ApplicationVersions[0].Status' \
                  --output text --region ${AWS_REGION}
                """, returnStdout: true).trim()
                return (status == 'PROCESSED')
              }
            }

            echo "🔄 Actualizando entorno ${ENV_NAME}..."
            writeFile file: 'eb-options.json', text: '''
            [
              {
                "Namespace": "aws:elasticbeanstalk:application:environment",
                "OptionName": "NODE_ENV",
                "Value": "production"
              }
            ]
            '''
            sh """
              aws elasticbeanstalk update-environment \
              --environment-name ${ENV_NAME} \
              --version-label ${VERSION_LABEL} \
              --option-settings file://eb-options.json \
              --region ${AWS_REGION}
            """

            echo "⏳ Esperando que el entorno esté en estado 'Ready'..."
            timeout(time: 5, unit: 'MINUTES') {
              waitUntil {
                def envStatus = sh(script: """
                  aws elasticbeanstalk describe-environments \
                  --application-name ${APP_NAME} \
                  --environment-names ${ENV_NAME} \
                  --query 'Environments[0].Status' \
                  --output text --region ${AWS_REGION}
                """, returnStdout: true).trim()
                return (envStatus == 'Ready')
              }
            }

            echo "✅ Entorno actualizado. Estado actual:"
            sh """
              aws elasticbeanstalk describe-environments \
              --application-name ${APP_NAME} \
              --environment-names ${ENV_NAME} \
              --query 'Environments[0].[Status, Health, CNAME]' \
              --output table --region ${AWS_REGION}
            """
          }
        }
      }
    }
  }

  post {
    success {
      echo '✅ Despliegue completado exitosamente.'
    }
    failure {
      echo '❌ Error en despliegue AWS: revisar logs.'
    }
    always {
      archiveArtifacts artifacts: '*.tar.gz', fingerprint: true
      cleanWs()
    }
  }
}
