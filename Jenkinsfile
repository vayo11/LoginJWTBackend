pipeline {
  agent any

  environment {
    AWS_REGION    = 'us-east-1'
    APP_NAME      = 'autismoamigo-api-dev'
    REPO_NAME     = 'LoginJWTBackend'
    ENV_NAME      = "${REPO_NAME}-env"
    ARCHIVE_NAME  = "${REPO_NAME}-${BUILD_NUMBER}.tar.gz"
    BUCKET_NAME   = 'autismoamigo-deploy-vayo11'
    STACK_NAME    = 'Node.js 18 running on 64bit Amazon Linux 2'
    VERSION_LABEL = "v-${BUILD_NUMBER}"
    PATH          = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/home/ec2-user/.nvm/versions/node/v18.x/bin"
  }

  stages {

    stage('Limpiar Workspace') {
      steps {
        deleteDir()
      }
    }

    stage('Verificar Node.js') {
      steps {
        script {
          def nodeCheck = sh(script: 'command -v node || echo "not_installed"', returnStdout: true).trim()
          if (nodeCheck == "not_installed") {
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

          def versions = sh(script: 'node -v && npm -v', returnStdout: true).trim()
          echo "Versiones instaladas:\n${versions}"
        }
      }
    }

    stage('Clonar Repositorio') {
      steps {
        checkout([
          $class: 'GitSCM',
          branches: [[name: '*/main']],
          userRemoteConfigs: [[
            url: "https://github.com/vayo11/${REPO_NAME}.git",
            credentialsId: 'github-token-id'
          ]]
        ])
      }
    }

    stage('Instalar Dependencias') {
      steps {
        sh 'npm install'
      }
    }

    stage('Empaquetar Código en tar.gz') {
      steps {
        sh """
          tar --exclude='*.tar.gz' --exclude='.git' -czf ${ARCHIVE_NAME} .
        """
      }
    }

    stage('Subir a S3') {
      steps {
        withCredentials([[$class: 'AmazonWebServicesCredentialsBinding', credentialsId: 'aws-credentials-id']]) {
          sh """
            set -e
            aws s3 cp ${ARCHIVE_NAME} s3://${BUCKET_NAME}/${REPO_NAME}/${ARCHIVE_NAME}
          """
        }
      }
    }

    stage('Crear entorno si no existe') {
      steps {
        withCredentials([[$class: 'AmazonWebServicesCredentialsBinding', credentialsId: 'aws-credentials-id']]) {
          sh """
            set -e
            ENV_EXISTS=\$(aws elasticbeanstalk describe-environments \
              --application-name "${APP_NAME}" \
              --environment-names "${ENV_NAME}" \
              --query "Environments[0].EnvironmentName" --output text 2>/dev/null || echo "null")

            if [ "\$ENV_EXISTS" = "null" ]; then
              echo "🟢 Creando entorno ${ENV_NAME}"
              aws elasticbeanstalk create-environment \\
                --application-name "${APP_NAME}" \\
                --environment-name "${ENV_NAME}" \\
                --solution-stack-name "${STACK_NAME}" \\
                --version-label "${VERSION_LABEL}" \\
                --source-bundle S3Bucket="${BUCKET_NAME}",S3Key="${REPO_NAME}/${ARCHIVE_NAME}" \\
                --option-settings Namespace=aws:elasticbeanstalk:application:environment,OptionName=NODE_ENV,Value=production
            else
              echo "⚠️ El entorno ${ENV_NAME} ya existe"
            fi
          """
        }
      }
    }

    stage('Crear versión y desplegar') {
      steps {
        withCredentials([[$class: 'AmazonWebServicesCredentialsBinding', credentialsId: 'aws-credentials-id']]) {
          sh """
            set -e
            aws elasticbeanstalk create-application-version \\
              --application-name "${APP_NAME}" \\
              --version-label "${VERSION_LABEL}" \\
              --source-bundle S3Bucket="${BUCKET_NAME}",S3Key="${REPO_NAME}/${ARCHIVE_NAME}"

            aws elasticbeanstalk update-environment \\
              --environment-name "${ENV_NAME}" \\
              --version-label "${VERSION_LABEL}"
          """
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
      echo "❌ Pipeline falló - revisar los logs"
    }
    success {
      echo "✅ Despliegue exitoso en Elastic Beanstalk"
    }
  }
}
