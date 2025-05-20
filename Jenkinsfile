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
    // Asegúrate de incluir todas las rutas posibles
    PATH = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/home/ec2-user/.nvm/versions/node/v18.x/bin"
  }

  stages {
    stage('Preparar Entorno') {
      steps {
        deleteDir()
      }
    }

    stage('Verificar Node.js') {
      steps {
        script {
          try {
            // Método más robusto para verificar Node.js
            def nodeCheck = sh(returnStd: true, script: '''
              if command -v node >/dev/null 2>&1; then
                echo "installed"
              else
                echo "not_installed"
              fi
            ''').trim()
            
            if (nodeCheck == "not_installed") {
              error """
              [ERROR] Node.js no está disponible para el usuario Jenkins
              
              Solución requerida en el servidor:
              1. Conéctate via SSH
              2. Ejecuta estos comandos:
                 sudo ln -sf /home/ec2-user/.nvm/versions/node/v18.x/bin/node /usr/local/bin/node
                 sudo ln -sf /home/ec2-user/.nvm/versions/node/v18.x/bin/npm /usr/local/bin/npm
                 sudo chmod 755 /usr/local/bin/node
                 sudo chmod 755 /usr/local/bin/npm
              3. Verifica con: sudo -u jenkins node --version
              """
            }
            
            // Obtener versiones
            def versions = sh(returnStd: true, script: 'node --version && npm --version').trim()
            echo "Versiones instaladas:\n${versions}"
          } catch(e) {
            error "Error verificando Node.js: ${e.getMessage()}"
          }
        }
      }
    }

    // Resto de tus stages permanecen igual...
    stage('Clonar Repositorio') {
      steps {
        checkout([
          $class: 'GitSCM',
          branches: [[name: '*/main']],
          extensions: [],
          userRemoteConfigs: [[
            credentialsId: 'github-token-id',
            url: "https://github.com/vayo11/${REPO_NAME}.git"
          ]]
        ])
      }
    }

    stage('Instalar Dependencias') {
      steps {
        sh 'npm install'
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
          sh '''#!/bin/bash
            ENV_EXISTS=$(aws elasticbeanstalk describe-environments --application-name ''' + APP_NAME + ''' --environment-names ''' + ENV_NAME + ''' --query "Environments[0].EnvironmentName" --output text 2>/dev/null || echo "null")
            if [ "$ENV_EXISTS" = "null" ]; then
              echo "Creando entorno ''' + ENV_NAME + '''"
              aws elasticbeanstalk create-environment \\
                --application-name ''' + APP_NAME + ''' \\
                --environment-name ''' + ENV_NAME + ''' \\
                --solution-stack-name "''' + STACK_NAME + '''" \\
                --version-label ''' + VERSION_LABEL + ''' \\
                --source-bundle S3Bucket=''' + BUCKET_NAME + ''',S3Key=''' + REPO_NAME + '''/''' + ZIP_FILE + ''' \\
                --option-settings Namespace=aws:elasticbeanstalk:application:environment,OptionName=NODE_ENV,Value=production
            else
              echo "Entorno ''' + ENV_NAME + ''' ya existe"
            fi
          '''
        }
      }
    }

    stage('Crear versión y actualizar') {
      steps {
        withCredentials([[$class: 'AmazonWebServicesCredentialsBinding', credentialsId: 'aws-credentials-id']]) {
          sh '''#!/bin/bash
            aws elasticbeanstalk create-application-version \\
              --application-name ''' + APP_NAME + ''' \\
              --version-label ''' + VERSION_LABEL + ''' \\
              --source-bundle S3Bucket=''' + BUCKET_NAME + ''',S3Key=''' + REPO_NAME + '''/''' + ZIP_FILE + '''

            aws elasticbeanstalk update-environment \\
              --environment-name ''' + ENV_NAME + ''' \\
              --version-label ''' + VERSION_LABEL + '''
          '''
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
      echo "Pipeline falló - Revisar logs para más detalles"
    }
  }
}