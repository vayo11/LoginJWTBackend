pipeline {
  agent any

  environment {
    AWS_REGION = 'us-east-1'
    APP_NAME = 'autismoamigo-api-dev'
    REPO_NAME = 'LoginJWTBackend'
    ENV_NAME = "${REPO_NAME}-env"
    ZIP_FILE = "${REPO_NAME}-${BUILD_NUMBER}.zip"
    BUCKET_NAME = 'autismoamigo-deploy-vayo11' 
    STACK_NAME = 'Node.js 18 running on 64bit Amazon Linux 2'
    VERSION_LABEL = "v-${BUILD_NUMBER}"
  }

  stages {
    stage('Preparar Entorno') {
      steps {
        script {
          // Forzar eliminación de workspace existente
          deleteDir()
        }
      }
    }

    stage('Clonar Repositorio') {
      steps {
        script {
          try {
            // Método alternativo usando checkout directo
            checkout scm: [
              $class: 'GitSCM',
              branches: [[name: '*/main']], // <- Especificación explícita
              doGenerateSubmoduleConfigurations: false,
              extensions: [],
              submoduleCfg: [],
              userRemoteConfigs: [[
                credentialsId: 'github-token-id',
                url: "https://github.com/vayo11/${REPO_NAME}.git"
              ]]
            ]
            sh 'git branch -a' // Verificación
          } catch(e) {
            error "Error al clonar repositorio: ${e}"
          }
        }
      }
    }

    stage('Instalar Dependencias') {
      steps {
        sh 'npm install' // ⚠️ Usa 'pip install -r requirements.txt' si es Python
      }
    }

    stage('Build (opcional)') {
      when {
        expression { env.REPO_NAME == 'AutismoAmigo' } // solo para React
      }
      steps {
        sh 'npm run build'
      }
    }

    stage('Empaquetar ZIP') {
      steps {
        sh "zip -r ${ZIP_FILE} * .[^.]*"
      }
    }

    stage('Subir a S3') {
      steps {
        withCredentials([[$class: 'AmazonWebServicesCredentialsBinding', credentialsId: 'aws-credentials-id']]) {
          sh "aws s3 cp ${ZIP_FILE} s3://${BUCKET_NAME}/${REPO_NAME}/${ZIP_FILE}"
        }
      }
    }

    stage('Crear entorno si no existe') {
      steps {
        withCredentials([[$class: 'AmazonWebServicesCredentialsBinding', credentialsId: 'aws-credentials-id']]) {
          sh """
            ENV_EXISTS=$(aws elasticbeanstalk describe-environments --application-name ${APP_NAME} --environment-names ${ENV_NAME} --query "Environments[0].EnvironmentName" --output text 2>/dev/null || echo "null")
            if [ "$ENV_EXISTS" = "null" ]; then
              echo "Creando entorno ${ENV_NAME}"
              aws elasticbeanstalk create-environment \\
                --application-name ${APP_NAME} \\
                --environment-name ${ENV_NAME} \\
                --solution-stack-name "${STACK_NAME}" \\
                --version-label ${VERSION_LABEL} \\
                --source-bundle S3Bucket=${BUCKET_NAME},S3Key=${REPO_NAME}/${ZIP_FILE} \\
                --option-settings Namespace=aws:elasticbeanstalk:application:environment,OptionName=NODE_ENV,Value=production
            else
              echo "Entorno ${ENV_NAME} ya existe"
            fi
          """
        }
      }
    }

    stage('Crear versión y actualizar') {
      steps {
        withCredentials([[$class: 'AmazonWebServicesCredentialsBinding', credentialsId: 'aws-credentials-id']]) {
          sh """
            aws elasticbeanstalk create-application-version \\
              --application-name ${APP_NAME} \\
              --version-label ${VERSION_LABEL} \\
              --source-bundle S3Bucket=${BUCKET_NAME},S3Key=${REPO_NAME}/${ZIP_FILE}

            aws elasticbeanstalk update-environment \\
              --environment-name ${ENV_NAME} \\
              --version-label ${VERSION_LABEL}
          """
        }
      }
    }
  }
    post {
    always {
      archiveArtifacts artifacts: "*.zip", onlyIfSuccessful: false
      cleanWs()
    }
    failure {
      slackSend channel: '#notificaciones',
                message: "Falló el pipeline ${env.JOB_NAME} #${env.BUILD_NUMBER}"
    }
  }
}
