pipeline {
    agent any

    environment {
        IMAGE_NAME = 'inbox2whatsapp'
        CONTAINER_NAME = 'inbox2whatsapp-test'
        PORT = '8082'
    }

    stages {
        stage('Checkout') {
            steps {
                git branch: 'main',
                    url: 'https://github.com/madhusree1227-lab/inbox2whatsapp.git'
            }
        }

        stage('Build Docker Image') {
            steps {
                sh 'docker build -t ${IMAGE_NAME}:latest .'
            }
        }

        stage('Deploy Application') {
            steps {
                sh '''
                    docker rm -f ${CONTAINER_NAME} || true

                    docker run -d \
                      --name ${CONTAINER_NAME} \
                      --restart unless-stopped \
                      --env-file /var/lib/jenkins/inbox2whatsapp.env \
                      -p ${PORT}:8080 \
                      -v inbox2whatsapp_sessions:/app/.wwebjs_auth \
                      ${IMAGE_NAME}:latest
                '''
            }
        }

        stage('Verify Deployment') {
            steps {
                sh '''
                    sleep 10
                    docker ps --filter name=${CONTAINER_NAME}
                    docker logs --tail 30 ${CONTAINER_NAME}
                '''
            }
        }
    }
}
